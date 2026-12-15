(() => {
  // One logical pixel per cell. Scale only the finished framebuffer.
  function drawOrbit(canvas) {
    const ctx = canvas.getContext("2d");
    function block(x, y, w, h, color) {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    }
    const white = "#fff4cb", mint = "#70ffe1";
    ["#161338","#231958","#40237b","#7339a1","#c458aa","#fc878d"].forEach(
      (color, i) => block(0, [0,8,17,23,28,32][i], 144, 42, color)
    );
    for (let i = 0; i < 60; i++) {
      block(i * 41 % 144, (i * i + 3 * i) % 27, 1, 1, i % 3 ? "#9179cb" : white);
    }
    for (const [x,y] of [[9,14],[49,7],[86,16],[130,6]]) {
      block(x-1,y,3,1,white);
      block(x,y-2,1,5,white);
    }
    // Ringed planet, with the near half of the ring crossing its face.
    function ring(start, end) {
      for (let x = start; x < end; x++) {
        block(x, 17 - Math.floor((x-110)/4), 1, 2, white);
      }
    }
    ring(91,130);
    for (let y = -11; y <= 11; y++) {
      const r = Math.floor(Math.sqrt(128-y*y));
      block(110-r,15+y,2*r+1,1,["#ffe89c","#ffae79","#ff8589","#eb5b91","#a94091"][Math.floor((y+11)/5)]);
    }
    ring(96,125);
    for (let x = 0; x < 144; x++) {
      const ridge = Math.round(31+4*Math.sin(x/9)+2*Math.cos(x/3));
      block(x,ridge,1,18,"#543187");
      block(x,Math.round(36+3*Math.cos(x/7)),1,12,"#271953");
      block(x,Math.min(39,32+Math.floor(Math.abs(x-30)/4)),1,12,"#100f2e");
    }
    // A little probe with a solar array and twin thrusters.
    const palette = { x:"#100f2e", w:white, s:"#a399ea", m:mint, b:"#3465ad", p:"#ff5787" };
    const probe = [
      "...........w",
      "..........www",
      "...........s",
      "........xxxxxxx",
      ".......xwwwwwwwx",
      "xxxxxx.xwxxxxxsx.xxxxxx",
      "xmbbbxsxwxmmmxsxsxbbbmx",
      "xbbbbxsxwxbmbxsxsxbbbbx",
      "xxxxxx.xwxxxxxsx.xxxxxx",
      ".......xsswwwssx",
      "........xxxxxxx",
      ".........p...p",
      ".........w...w",
    ];
    probe.forEach((row, y) => [...row].forEach((c, x) => {
      if (palette[c]) block(19+x, 9+y, 1, 1, palette[c]);
    }));
    ["pp.pp","ppppp","ppppp",".ppp.","..p.."].forEach((row,y) =>
      [...row].forEach((c,x) => { if (c==="p") block(45+x,9+y,1,1,palette.p); })
    );
  }

  const number = new Intl.NumberFormat();
  const format = (value) => number.format(value ?? 0);

  function create({ floating = false } = {}) {
    const root = document.createElement("section");
    root.id = floating ? "tc-root" : "tc-popup";
    root.setAttribute("aria-label", "Conversation token counter");
    root.innerHTML = `
      <div id="tc-badge">
        <div class="tc-header">
          <span class="tc-brand">Orbit <span>/</span> Tokens</span>
          <button type="button" aria-controls="tc-details" aria-expanded="true" aria-label="Collapse token counter">−</button>
        </div>
        <div id="tc-details">
          <canvas width="144" height="42" aria-hidden="true"></canvas>
          <div class="tc-screen">
            <div class="tc-caption"><span>Total tokens</span><span data-tc-total-words></span></div>
            <div data-tc-total></div>
            <div class="tc-meter" aria-hidden="true"><i></i></div>
            <div class="tc-pair">
              ${["user", "assistant"].map(role => `
                <div>
                  <span class="tc-role">${role}</span>
                  <strong data-tc-${role}></strong>
                  <span data-tc-${role}-words></span>
                </div>`).join("")}
            </div>
          </div>
          <div class="tc-caption"><span data-tc-messages></span><span data-tc-state></span></div>
          <div data-tc-mode role="status"></div>
          <details><summary>Diagnostics</summary><div data-tc-debug></div></details>
        </div>
      </div>`;
    const badge = root.firstElementChild;
    const details = root.querySelector("#tc-details");
    const button = root.querySelector("button");
    const meter = root.querySelector(".tc-meter");
    const total = root.querySelector("[data-tc-total]");
    const screen = total.parentElement;
    const nodes = Object.fromEntries(["total", "user", "assistant", "total-words", "user-words",
      "assistant-words", "messages", "mode", "state", "debug"].map(key => [key, root.querySelector(`[data-tc-${key}]`)]));
    drawOrbit(root.querySelector("canvas"));

    if (floating) {
      button.addEventListener("click", () => {
        const compact = !details.hidden;
        details.hidden = compact;
        root.classList.toggle("tc-compact", compact);
        if (compact) button.before(total);
        else screen.insertBefore(total, meter);
        button.textContent = compact ? "+" : "−";
        button.setAttribute("aria-expanded", String(!compact));
        button.setAttribute("aria-label", compact ? "Expand token counter" : "Collapse token counter");
      });
    } else {
      button.remove();
      root.querySelector(".tc-header").insertAdjacentHTML("beforeend", '<span class="tc-code">TC–02</span>');
    }

    function render(stats = {}) {
      const debug = stats.debug || {};
      const state = !stats.ready ? "Pending" : debug.partial ? "Partial" :
        stats.source === "backend-cache" ? "Cached" : "Complete";
      root.dataset.state = state;
      for (const role of ["total", "user", "assistant"]) {
        nodes[role].textContent = format(stats[role + "Tokens"]);
        nodes[role + "-words"].textContent = format(stats[role + "Words"]) + " words";
      }
      const sum = stats.userTokens + stats.assistantTokens;
      meter.firstElementChild.style.width = (sum ? 100 * stats.userTokens / sum : 0) + "%";
      meter.classList.toggle("tc-empty", !sum);
      nodes.messages.textContent = format(stats.messageCount) + (stats.messageCount === 1 ? " message" : " messages");
      nodes.state.textContent = state;
      nodes.mode.textContent = stats.mode || "loading";
      const lines = [
        "Source: " + (debug.source || "waiting"),
        "Active turns: " + format(debug.turnsExported),
        "Mapping nodes: " + format(debug.mappingNodes),
        "Raw messages: " + format(debug.messagesArrayLength),
        "Pagination pages: " + format(debug.paginationPages),
        "Candidate: " + (debug.candidate || "none"),
        "Content types: " + (debug.contentTypes || "none"),
        "Current node: " + (debug.currentNode || "none"),
        "Fallbacks: " + (debug.fallbacks?.join(" | ") || "none")
      ];
      nodes.debug.textContent = lines.join("\n");
      badge.title = [state, nodes.mode.textContent, ...lines].join("\n");
    }
    return { root, render };
  }

  globalThis.__orbitDashboard = { create };
})();
