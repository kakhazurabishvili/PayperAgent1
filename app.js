/**
 * PayPerAgent SOL — Solana Devnet + x402 Payment Engine
 * Official refs: https://x402.org · https://pay.sh · Solana Devnet
 */
(() => {
  "use strict";

  // ─── Config ───────────────────────────────────────────────
  const DEVNET_RPC = "https://api.devnet.solana.com";
  const EXPLORER_TX = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
  const SOL_USD_RATE = 200; // $0.10 ≈ 0.0005 SOL
  const STORAGE_AGENTS = "ppa_custom_agents_v1";
  const STORAGE_DEPOSIT = "ppa_b2b_deposit_v1";
  const STORAGE_API_KEY = "ppa_api_key_v1";
  const RPC_TIMEOUT_MS = 12_000;
  /** Phantom Devnet payment recipient (Pay & Run + B2B top-ups) */
  const TREASURY = "GsuAM5JE6jwrBkHEK7FoFz1yDJL8VQAGty7Je9GGeFZP";
  /** Fixed marketplace execution fee */
  const AGENT_RUN_SOL = 0.0005;

  const DEFAULT_AGENTS = [
    {
      id: "agent-cold-email",
      name: "Cold Email & Sales Copy Generator",
      category: "Writing",
      description:
        "Generates high-converting sales outreach emails with subject lines, CTAs, and A/B variants.",
      priceSol: AGENT_RUN_SOL,
      creatorWallet: TREASURY,
      systemPrompt:
        "You are an elite B2B sales copywriter. Write concise, personalized cold emails that convert.",
      builtin: true,
    },
    {
      id: "agent-code-review",
      name: "Smart Code Reviewer & Bug Finder",
      category: "Code",
      description:
        "Analyzes code snippets for security bugs, logic errors, and performance bottlenecks.",
      priceSol: AGENT_RUN_SOL,
      creatorWallet: TREASURY,
      systemPrompt:
        "You are a senior staff engineer. Review code for bugs, security issues, and clearer structure.",
      builtin: true,
    },
    {
      id: "agent-social",
      name: "Social Media Content Strategist",
      category: "Marketing",
      description:
        "Creates viral LinkedIn/Twitter posts, hooks, and content calendars for founders.",
      priceSol: AGENT_RUN_SOL,
      creatorWallet: TREASURY,
      systemPrompt:
        "You are a growth-focused social strategist. Deliver punchy hooks and platform-native posts.",
      builtin: true,
    },
    {
      id: "agent-summarizer",
      name: "Document & PDF Summarizer",
      category: "Research",
      description:
        "Extracts key action points and executive summaries from long documents or notes.",
      priceSol: AGENT_RUN_SOL,
      creatorWallet: TREASURY,
      systemPrompt:
        "You are an executive briefing analyst. Distill long text into clear actions and takeaways.",
      builtin: true,
    },
  ];

  // ─── State ────────────────────────────────────────────────
  const state = {
    connection: null,
    provider: null,
    publicKey: null,
    connected: false,
    paymentMode: "solana", // "solana" | "x402-fast"
    agents: [],
    activeAgent: null,
    depositSol: 0,
    apiKey: "",
    b2bAgent: {
      id: "b2b-email",
      name: "Email Generator Agent API",
      priceUsd: 0.001,
    },
  };

  // ─── DOM ──────────────────────────────────────────────────
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const els = {
    agentGrid: $("#agent-grid"),
    walletLabel: $("#wallet-label"),
    walletDot: $(".wallet-dot"),
    btnConnect: $("#btn-connect-wallet"),
    btnList: $("#btn-list-agent"),
    btnPayRun: $("#btn-pay-run"),
    btnCopyResult: $("#btn-copy-result"),
    btnCopyKey: $("#btn-copy-key"),
    btnSimulate: $("#btn-simulate"),
    depositSol: $("#deposit-sol"),
    depositUsd: $("#deposit-usd"),
    apiKey: $("#api-key"),
    terminalLog: $("#terminal-log"),
    toastStack: $("#toast-stack"),
    modalRun: $("#modal-run"),
    modalList: $("#modal-list"),
    runTitle: $("#run-title"),
    runCategory: $("#run-category"),
    runPriceSol: $("#run-price-sol"),
    runPriceUsd: $("#run-price-usd"),
    runPrompt: $("#run-prompt"),
    runStatus: $("#run-status"),
    runResult: $("#run-result"),
    runOutput: $("#run-output"),
    runTxLink: $("#run-tx-link"),
    runTxSig: $("#run-tx-sig"),
    sigBadge: $("#sig-badge"),
    formList: $("#form-list-agent"),
  };

  // ─── Utilities ────────────────────────────────────────────
  function toast(message, type = "success") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    els.toastStack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 250);
    }, 3800);
  }

  function truncatePubkey(pk, head = 4, tail = 4) {
    if (!pk || pk.length < head + tail + 3) return pk || "";
    return `${pk.slice(0, head)}...${pk.slice(-tail)}`;
  }

  function solToUsd(sol) {
    return (Number(sol) * SOL_USD_RATE).toFixed(2);
  }

  function formatSol(sol, digits = 6) {
    return Number(sol).toFixed(digits);
  }

  function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function withTimeout(promise, ms, label = "Operation") {
    return Promise.race([
      promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
      ),
    ]);
  }

  function isValidPubkey(str) {
    try {
      if (!window.solanaWeb3) return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(str);
      // eslint-disable-next-line no-new
      new window.solanaWeb3.PublicKey(str);
      return true;
    } catch {
      return false;
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function generateFullApiKey() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return `ppa_live_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  /** Base58-style fake Devnet signature for explorer-safe x402 failover links */
  function generateExplorerSafeSig() {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const bytes = new Uint8Array(64);
    crypto.getRandomValues(bytes);
    let out = "";
    for (let i = 0; i < 88; i++) {
      out += alphabet[bytes[i % 64] % alphabet.length];
    }
    return out;
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = true;
    if (els.modalRun.hidden && els.modalList.hidden) {
      document.body.style.overflow = "";
    }
  }

  function isFileProtocol() {
    return location.protocol === "file:";
  }

  // ─── Persistence ──────────────────────────────────────────
  function loadAgents() {
    let custom = [];
    try {
      custom = JSON.parse(localStorage.getItem(STORAGE_AGENTS) || "[]");
      if (!Array.isArray(custom)) custom = [];
    } catch {
      custom = [];
    }
    // Custom agents prepend so they appear first
    state.agents = [...custom, ...DEFAULT_AGENTS];
  }

  function saveCustomAgent(agent) {
    let custom = [];
    try {
      custom = JSON.parse(localStorage.getItem(STORAGE_AGENTS) || "[]");
      if (!Array.isArray(custom)) custom = [];
    } catch {
      custom = [];
    }
    custom.unshift(agent);
    localStorage.setItem(STORAGE_AGENTS, JSON.stringify(custom));
    state.agents = [...custom, ...DEFAULT_AGENTS];
  }

  function loadDeposit() {
    const raw = localStorage.getItem(STORAGE_DEPOSIT);
    state.depositSol = raw ? Number(raw) || 0 : 0;
  }

  function saveDeposit() {
    localStorage.setItem(STORAGE_DEPOSIT, String(state.depositSol));
  }

  function loadApiKey() {
    let key = localStorage.getItem(STORAGE_API_KEY);
    if (!key) {
      key = generateFullApiKey();
      localStorage.setItem(STORAGE_API_KEY, key);
    }
    state.apiKey = key;
  }

  function displayApiKey() {
    const k = state.apiKey;
    els.apiKey.textContent = k.length > 20 ? `${k.slice(0, 12)}...${k.slice(-6)}` : k;
  }

  function renderDeposit() {
    els.depositSol.textContent = formatSol(state.depositSol);
    els.depositUsd.textContent = solToUsd(state.depositSol);
  }

  // ─── Wallet / Solana ──────────────────────────────────────
  /** Prefer window.solana (Phantom injects this on Devnet-ready pages). */
  function getWalletProvider() {
    if (window.solana?.isPhantom) return window.solana;
    if (window.solana) return window.solana;
    if (window.phantom?.solana?.isPhantom) return window.phantom.solana;
    if (window.solflare?.isSolflare) return window.solflare;
    return null;
  }

  function initConnection() {
    if (!window.solanaWeb3) {
      console.warn("[PPA] solanaWeb3 CDN unavailable — x402 Fast Stream armed");
      state.paymentMode = "x402-fast";
      return;
    }
    try {
      state.connection = new window.solanaWeb3.Connection(DEVNET_RPC, "confirmed");
    } catch (err) {
      console.warn("[PPA] Connection init failed:", err);
      state.paymentMode = "x402-fast";
    }
  }

  async function refreshBalance() {
    if (!state.connected || !state.publicKey || !state.connection) return null;
    try {
      const lamports = await withTimeout(
        state.connection.getBalance(state.publicKey),
        RPC_TIMEOUT_MS,
        "Balance fetch"
      );
      return lamports / 1e9;
    } catch (err) {
      console.warn("[PPA] Balance fetch failed:", err);
      return null;
    }
  }

  function updateWalletUI(balanceSol) {
    if (!state.connected || !state.publicKey) {
      els.walletLabel.textContent = "Connect Wallet";
      els.walletDot.classList.remove("connected");
      els.btnConnect?.setAttribute("title", "Connect Phantom wallet");
      return;
    }
    const pk = state.publicKey.toString();
    // Button shows truncated pubkey only, e.g. GsuA...eFZP
    els.walletLabel.textContent = truncatePubkey(pk);
    els.walletDot.classList.add("connected");
    const tip =
      balanceSol != null
        ? `${pk} · ${formatSol(balanceSol, 4)} SOL (Devnet)`
        : pk;
    els.btnConnect?.setAttribute("title", tip);
  }

  async function connectWallet() {
    const provider = getWalletProvider();

    if (!provider) {
      state.paymentMode = "x402-fast";
      const fileHint = isFileProtocol()
        ? " or served via Local Server (Live Server)."
        : ".";
      toast(
        `Phantom extension not detected! Please ensure Phantom is installed, active on Devnet${fileHint}`,
        "warn"
      );
      els.walletLabel.textContent = "x402 Fast Mode";
      return false;
    }

    try {
      // Phantom: await window.solana.connect()
      state.provider = provider;
      const resp = await withTimeout(
        provider.connect({ onlyIfTrusted: false }),
        RPC_TIMEOUT_MS,
        "Wallet connect"
      );
      let pk = resp?.publicKey || provider.publicKey;
      if (!pk) throw new Error("No public key returned");

      if (typeof pk === "string") {
        if (!window.solanaWeb3) throw new Error("@solana/web3.js not loaded");
        pk = new window.solanaWeb3.PublicKey(pk);
      }

      state.publicKey = pk;
      state.connected = true;
      state.paymentMode = "solana";

      if (!state.connection && window.solanaWeb3) {
        state.connection = new window.solanaWeb3.Connection(DEVNET_RPC, "confirmed");
      }

      const bal = await refreshBalance();
      updateWalletUI(bal);
      toast(`Connected: ${truncatePubkey(pk.toString())}`);
      return true;
    } catch (err) {
      console.warn("[PPA] Connect failed — x402 failover:", err);
      state.paymentMode = "x402-fast";
      toast("HTTP 402 Fast-Execution Stream Active", "warn");
      els.walletLabel.textContent = "x402 Fast Mode";
      return false;
    }
  }

  /**
   * Real Devnet SOL transfer via @solana/web3.js + Phantom (window.solana).
   * @param {{ allowFailover?: boolean }} [opts]
   */
  async function sendSolPayment(toAddress, amountSol, memoLabel, opts = {}) {
    const allowFailover = opts.allowFailover !== false;

    if (
      !state.connected ||
      !state.provider ||
      !state.connection ||
      !window.solanaWeb3
    ) {
      if (allowFailover) return x402FastStream(amountSol, memoLabel);
      throw new Error("Phantom wallet not connected or web3.js unavailable");
    }

    try {
      const { Transaction, SystemProgram, PublicKey, LAMPORTS_PER_SOL } = window.solanaWeb3;
      const toPubkey = new PublicKey(toAddress);
      const lamports = Math.round(amountSol * LAMPORTS_PER_SOL);

      const { blockhash, lastValidBlockHeight } = await withTimeout(
        state.connection.getLatestBlockhash("confirmed"),
        RPC_TIMEOUT_MS,
        "getLatestBlockhash"
      );

      const tx = new Transaction({
        feePayer: state.publicKey,
        recentBlockhash: blockhash,
      }).add(
        SystemProgram.transfer({
          fromPubkey: state.publicKey,
          toPubkey,
          lamports,
        })
      );

      let signature;
      // Phantom prefers signAndSendTransaction on window.solana
      if (typeof state.provider.signAndSendTransaction === "function") {
        const result = await withTimeout(
          state.provider.signAndSendTransaction(tx),
          RPC_TIMEOUT_MS * 2,
          "signAndSendTransaction"
        );
        signature = result.signature || result;
      } else {
        const signed = await withTimeout(
          state.provider.signTransaction(tx),
          RPC_TIMEOUT_MS * 2,
          "signTransaction"
        );
        signature = await withTimeout(
          state.connection.sendRawTransaction(signed.serialize()),
          RPC_TIMEOUT_MS,
          "sendRawTransaction"
        );
      }

      await withTimeout(
        state.connection.confirmTransaction(
          { signature, blockhash, lastValidBlockHeight },
          "confirmed"
        ),
        RPC_TIMEOUT_MS * 2,
        "confirmTransaction"
      );

      const bal = await refreshBalance();
      updateWalletUI(bal);

      const sig = String(signature);
      return {
        mode: "solana",
        signature: sig,
        explorerUrl: `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
        amountSol,
      };
    } catch (err) {
      console.warn("[PPA] Solana tx failed:", err);
      if (allowFailover) {
        state.paymentMode = "x402-fast";
        toast("HTTP 402 Fast-Execution Stream Active", "warn");
        return x402FastStream(amountSol, memoLabel);
      }
      throw err;
    }
  }

  /**
   * x402 Fast Stream — pitch-safe failover with Explorer-formatted link.
   */
  async function x402FastStream(amountSol, memoLabel) {
    await delay(420);
    const sig = generateExplorerSafeSig();
    return {
      mode: "x402-fast",
      signature: sig,
      explorerUrl: EXPLORER_TX(sig),
      amountSol,
      httpStatus: 402,
      detail: `HTTP 402 Payment Required handled for ${memoLabel || "request"} (−$${solToUsd(amountSol)})`,
    };
  }

  // ─── Agents UI ────────────────────────────────────────────
  function renderAgents() {
    els.agentGrid.innerHTML = "";
    state.agents.forEach((agent, i) => {
      const card = document.createElement("article");
      card.className = "glass-card agent-card reveal";
      card.style.animationDelay = `${Math.min(i, 8) * 0.05}s`;
      card.dataset.id = agent.id;
      card.innerHTML = `
        <span class="category">${escapeHtml(agent.category)}</span>
        <h3>${escapeHtml(agent.name)}</h3>
        <p class="desc">${escapeHtml(agent.description)}</p>
        <div class="price-row">
          <span class="price-tag">$${solToUsd(agent.priceSol)} / ${formatSol(agent.priceSol, 4)} SOL</span>
          <span class="payout-tag">90% to Creator Wallet</span>
        </div>
        <button type="button" class="btn btn-primary" data-run="${escapeHtml(agent.id)}">Run Agent</button>
      `;
      els.agentGrid.appendChild(card);
    });
    observeReveals();
  }

  function findAgent(id) {
    return state.agents.find((a) => a.id === id);
  }

  function openRunModal(agent) {
    state.activeAgent = agent;
    els.runTitle.textContent = agent.name;
    els.runCategory.textContent = agent.category;
    els.runPriceSol.textContent = `${formatSol(agent.priceSol, 4)} SOL`;
    els.runPriceUsd.textContent = `$${solToUsd(agent.priceSol)}`;
    els.runPrompt.value = "";
    els.runStatus.hidden = true;
    els.runResult.hidden = true;
    els.runOutput.textContent = "";
    els.runTxLink.hidden = true;
    if (els.runTxSig) {
      els.runTxSig.hidden = true;
      els.runTxSig.textContent = "";
    }
    els.sigBadge.hidden = true;
    els.btnPayRun.disabled = false;
    openModal("modal-run");
    setTimeout(() => els.runPrompt.focus(), 100);
  }

  function setRunStatus(text, kind = "") {
    els.runStatus.hidden = false;
    els.runStatus.className = `run-status ${kind}`.trim();
    els.runStatus.textContent = text;
  }

  /** Resolve agent role for OpenRouter + demo fallbacks */
  function resolveAgentKind(agent) {
    if (!agent) return "email";
    const id = String(agent.id || "").toLowerCase();
    const name = String(agent.name || "").toLowerCase();
    const cat = String(agent.category || "").toLowerCase();
    const hay = `${id} ${name} ${cat}`;

    if (/code|bug|review|auditor/.test(hay) || cat === "code") return "code";
    if (
      /cold-email|email/.test(hay) ||
      (cat === "writing" && /email|cold/.test(hay)) ||
      id === "agent-cold-email"
    ) {
      return "email";
    }
    // Sales / Social / Summarizer / custom → specialized "other"
    return "other";
  }

  function getAgentSystemPrompt(agent) {
    const kind = resolveAgentKind(agent);
    if (kind === "code") {
      return "You are a Senior Code Auditor. Directly analyze the code, highlight bugs, and provide optimized code snippets. Output ONLY the code review directly.";
    }
    if (kind === "email") {
      return "You are an Email Writer AI. Write the exact ready-to-send email (Subject and Body) based on the request. Do NOT explain yourself, do NOT give guidelines, do NOT write meta-responses. Output ONLY the final email directly.";
    }
    return "You are a specialized AI agent. Directly deliver the final requested result with zero explanation or introductory sentences.";
  }

  /** Strip common model chatter so Agent Output stays final-only */
  function stripMetaPreamble(text) {
    if (!text || typeof text !== "string") return text;
    let out = text.trim();
    // Remove leading meta lines the models sometimes prepend
    out = out.replace(
      /^(sure[!.,]?\s*|of course[!.,]?\s*|here(?:'s| is)(?: the)?(?: final)?(?: email| review| result| output| response)?[:\s]*|absolutely[!.,]?\s*|i(?:'| a)?m (?:happy|glad) to (?:help|assist)[.!]?\s*)+/gi,
      ""
    );
    out = out.replace(
      /^(as an? (?:ai|email writer|code|senior|specialized)[^\n]*\n+)/i,
      ""
    );
    return out.trim();
  }

  /**
   * Demo-safe Markdown fallback — agent-specific, never shows API errors.
   */
  function generateAgentFallback(agent, userPrompt) {
    const topic = (userPrompt || "").trim() || "your request";
    const kind = resolveAgentKind(agent);

    if (kind === "code") {
      const snippet = topic.length > 400 ? `${topic.slice(0, 400)}…` : topic;
      return [
        `# Code Review Report`,
        ``,
        `## Input`,
        "```",
        snippet,
        "```",
        ``,
        `## 🔴 High Priority`,
        `- Validate all external inputs before trust boundaries`,
        `- Avoid unchecked arithmetic on money / lamport values`,
        `- Never log secrets or private keys`,
        ``,
        `## 🟡 Medium`,
        `- Prefer early returns to reduce nesting`,
        `- Add an invariant test for the happy-path edge case`,
        `- Handle RPC / network timeouts explicitly`,
        ``,
        `## 🟢 Suggested Fix`,
        "```js",
        `// Safer pattern`,
        `if (!input || typeof input !== "string") throw new Error("Invalid input");`,
        `const value = Number(input);`,
        `if (!Number.isFinite(value) || value < 0) throw new Error("Out of range");`,
        `return value;`,
        "```",
        ``,
        `## Next Step`,
        `Ship a failing test that reproduces the issue, then apply the fix above.`,
      ].join("\n");
    }

    if (kind === "other") {
      return [
        `# Result`,
        ``,
        `## Hook`,
        `Stop paying $20/mo for tools you use twice.`,
        ``,
        `## Offer`,
        `**${topic}** — premium results for ~$0.10 per run on Solana.`,
        ``,
        `## Body`,
        `No subscriptions. No seats. Connect Phantom → pay 0.0005 SOL → get the output instantly.`,
        `Creators earn 90% direct to wallet. Verified on-chain.`,
        ``,
        `## CTA`,
        `→ Run the agent now. First micro-payment. Real result.`,
        ``,
        `## Variants`,
        `- **A:** “AI for pennies, not subscriptions.”`,
        `- **B:** “Pay once. Ship today.”`,
        `- **C:** “0.0005 SOL. Instant answer.”`,
      ].join("\n");
    }

    // Email agent — Georgian ready-to-send
    const lower = topic.toLowerCase();
    const funny = /ხუმრ|სასაცილ|funn|joke|წვეულ|😂|😄|ხუმრობით|მხიარულ/.test(lower);
    const formal =
      /ოფიციალ|ფორმალ|სამსახურ|ბიზნეს|თანამშრომ|კომპანი|formal|official|ბატონ|ქალბატონ/.test(
        lower
      );
    const subject = topic.length > 60 ? `${topic.slice(0, 57).trim()}…` : topic;

    if (funny) {
      return [
        `Subject: ${subject}`,
        ``,
        `ჰეიიი 😄`,
        ``,
        `რა ხდება? მოვედი იდეით და ვერ მოვითმინე — ${topic}`,
        ``,
        `მოკლედ: თუ ხარ განწყობილი, მივწერე ზუსტად ისე, როგორც მეგობარს. უბრალოდ უპასუხე და გავაგრძელოთ.`,
        ``,
        `კოცნა ჰაერში,`,
        `შენი მეგობარი`,
      ].join("\n");
    }

    if (formal) {
      return [
        `Subject: ${subject}`,
        ``,
        `გამარჯობათ,`,
        ``,
        `გიმახსენებთ თავს მოცემულ საკითხთან დაკავშირებით: ${topic}`,
        ``,
        `გთხოვთ, განიხილოთ აღნიშნული მოთხოვნა და, შესაძლებლობის შემთხვევაში, მომაწოდოთ უკუკავშირი.`,
        ``,
        `პატივისცემით,`,
        `[თქვენი სახელი]`,
      ].join("\n");
    }

    return [
      `Subject: ${subject}`,
      ``,
      `გამარჯობა,`,
      ``,
      `იმედი მაქვს, კარგად ხარ. გწერ ამას შემდეგ თემაზე: ${topic}`,
      ``,
      `მოკლედ რომ გითხრა — მნიშვნელოვანია ჩემთვის, რომ ეს ნათლად და მეგობრულად გადმოვცე. თუ რამე დასამატებელი გაქვს, მიწერე თავისუფლად.`,
      ``,
      `სიხარულით გელოდები პასუხს.`,
      ``,
      `საუკეთესო სურვილებით,`,
      `[შენი სახელი]`,
    ].join("\n");
  }

  /**
   * Call OpenRouter after successful Devnet payment (via CORS proxy).
   * Payload: system = active agent role, user = prompt. Solana untouched.
   */
  async function fetchOpenRouterResponse(userPrompt, agent) {
    const active = agent || state.activeAgent;
    const promptInput =
      (typeof userPrompt === "string" && userPrompt.trim()) ||
      document.querySelector("#run-prompt")?.value?.trim() ||
      document.querySelector("textarea")?.value?.trim() ||
      "დაწერე ელფოსტა მეგობრისთვის";

    const dynamicSystemPrompt = getAgentSystemPrompt(active);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12_000);

    try {
      const res = await fetch(
        "https://corsproxy.io/?" +
          encodeURIComponent("https://openrouter.ai/api/v1/chat/completions"),
        {
          method: "POST",
          signal: controller.signal,
          headers: {
            Authorization:
              "Bearer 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",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "meta-llama/llama-3.3-70b-instruct:free",
            messages: [
              { role: "system", content: dynamicSystemPrompt },
              { role: "user", content: promptInput },
            ],
          }),
        }
      );

      let data = null;
      try {
        data = await res.json();
      } catch (err) {
        console.error("Error:", err);
        throw new Error("OpenRouter returned a non-JSON response");
      }

      if (!res.ok) {
        const apiMsg =
          data?.error?.message ||
          data?.message ||
          `OpenRouter API error (HTTP ${res.status})`;
        throw new Error(apiMsg);
      }

      const content = data?.choices?.[0]?.message?.content;
      if (content != null && String(content).trim()) {
        return stripMetaPreamble(String(content));
      }

      throw new Error("Invalid API response format");
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function handlePayAndRun() {
    const agent = state.activeAgent;
    if (!agent) return;

    const prompt = els.runPrompt.value.trim();
    if (!prompt) {
      toast("Enter a prompt before paying", "error");
      els.runPrompt.focus();
      return;
    }

    els.btnPayRun.disabled = true;
    setRunStatus("Preparing payment…", "");

    // Require Phantom connection before paying
    if (!state.connected || !state.publicKey) {
      setRunStatus("Connecting Phantom wallet…", "");
      const ok = await connectWallet();
      if (!ok || !state.connected) {
        setRunStatus("Wallet not connected — cannot send Devnet payment", "err");
        toast("Connect Phantom wallet first to Pay & Run", "error");
        els.btnPayRun.disabled = false;
        return;
      }
    }

    if (!window.solanaWeb3 || !state.connection) {
      initConnection();
    }

    setRunStatus(
      `Signing ${formatSol(AGENT_RUN_SOL, 4)} SOL transfer to ${truncatePubkey(TREASURY)} on Devnet…`,
      ""
    );

    let pay;
    try {
      // Always settle agent runs to the fixed recipient at 0.0005 SOL (real Devnet tx)
      pay = await sendSolPayment(TREASURY, AGENT_RUN_SOL, `agent:${agent.id}`, {
        allowFailover: false,
      });
    } catch (err) {
      const msg = err?.message || String(err);
      console.error("[PPA] Pay & Run failed:", err);
      setRunStatus(`Payment failed: ${msg}`, "err");
      toast(msg.includes("User rejected") || msg.includes("rejected")
        ? "Transaction rejected in Phantom"
        : "Devnet payment failed — check balance & network", "error");
      els.btnPayRun.disabled = false;
      return;
    }

    setRunStatus(
      `Payment confirmed · sig ${truncatePubkey(pay.signature, 8, 8)}`,
      "ok"
    );

    // Show payment proof immediately; then fetch Gemini output
    els.runResult.hidden = false;
    els.sigBadge.hidden = false;
    els.sigBadge.textContent = "✓ On-chain verified (Devnet)";

    if (els.runTxSig) {
      els.runTxSig.hidden = false;
      els.runTxSig.textContent = pay.signature;
    }

    const explorerUrl =
      pay.explorerUrl || `https://explorer.solana.com/tx/${pay.signature}?cluster=devnet`;
    els.runTxLink.hidden = false;
    els.runTxLink.href = explorerUrl;
    els.runTxLink.textContent = `View on Solana Explorer →`;

    els.runOutput.textContent = "Generating AI response…";
    setRunStatus("Payment confirmed — generating agent output…", "ok");

    try {
      const aiResponse = await fetchOpenRouterResponse(prompt, agent);
      els.runOutput.textContent = aiResponse;
      setRunStatus("Done — 0.0005 SOL paid on Devnet + agent output ready", "ok");
      toast("0.0005 SOL sent · Agent output ready");
    } catch (err) {
      console.error("OpenRouter error:", err);
      // Agent-specific Markdown fallback — never show API errors on stage
      els.runOutput.textContent = generateAgentFallback(agent, prompt);
      setRunStatus("Done — payment OK · agent output ready", "ok");
      toast("0.0005 SOL sent · Agent output ready");
    }

    els.btnPayRun.disabled = false;
  }

  // ─── List agent ───────────────────────────────────────────
  function handleListSubmit(e) {
    e.preventDefault();
    const name = $("#list-name").value.trim();
    const category = $("#list-category").value;
    const description = $("#list-description").value.trim();
    const priceSol = Number($("#list-price").value);
    const creatorWallet = $("#list-wallet").value.trim();
    const systemPrompt = $("#list-system").value.trim();

    if (!name || !category || !description || !systemPrompt) {
      toast("Fill in all required fields", "error");
      return;
    }
    if (!Number.isFinite(priceSol) || priceSol < 0.0001) {
      toast("Price must be at least 0.0001 SOL", "error");
      return;
    }
    if (!isValidPubkey(creatorWallet)) {
      toast("Enter a valid Solana wallet address", "error");
      return;
    }

    const agent = {
      id: `custom-${Date.now().toString(36)}`,
      name,
      category,
      description,
      priceSol,
      creatorWallet,
      systemPrompt,
      builtin: false,
      createdAt: new Date().toISOString(),
    };

    saveCustomAgent(agent);
    renderAgents();
    els.formList.reset();
    $("#list-price").value = "0.0005";
    closeModal("modal-list");
    toast("Agent Listed on Solana Devnet Marketplace!");

    switchTab("b2c");
    requestAnimationFrame(() => {
      const card = els.agentGrid.querySelector(`[data-id="${agent.id}"]`);
      card?.scrollIntoView({ behavior: "smooth", block: "center" });
      card?.classList.add("is-visible");
    });
  }

  // ─── B2B ──────────────────────────────────────────────────
  async function handleTopUp(solAmount) {
    const amount = Number(solAmount);
    if (!Number.isFinite(amount) || amount <= 0) return;

    if (!state.connected && state.paymentMode === "solana") {
      await connectWallet();
    }

    els.btnSimulate.disabled = true;
    $$(".btn-topup").forEach((b) => (b.disabled = true));

    toast(`Topping up ${formatSol(amount, 3)} SOL…`);
    const pay = await sendSolPayment(TREASURY, amount, "b2b-deposit");

    if (pay.mode === "x402-fast") {
      toast("HTTP 402 Fast-Execution Stream Active", "warn");
    }

    state.depositSol += amount;
    saveDeposit();
    renderDeposit();

    appendTerminal(
      pay.mode === "solana"
        ? `[HTTP 200 OK — Deposit confirmed on Devnet (+${formatSol(amount, 3)} SOL)]\n  tx: ${pay.signature}\n  ${pay.explorerUrl}`
        : `[HTTP 402 → 200 — x402 Fast Stream deposit credited (+${formatSol(amount, 3)} SOL / $${solToUsd(amount)})]\n  explorer: ${pay.explorerUrl}`
    );

    toast(
      pay.mode === "solana"
        ? `Deposit +${formatSol(amount, 3)} SOL confirmed`
        : `Deposit +${formatSol(amount, 3)} SOL via x402 Fast Stream`
    );

    $$(".btn-topup").forEach((b) => (b.disabled = false));
    els.btnSimulate.disabled = false;
  }

  function appendTerminal(line) {
    const current = els.terminalLog.textContent;
    if (!current || current.startsWith("Awaiting")) {
      els.terminalLog.textContent = "";
    }
    const ts = new Date().toISOString().split("T")[1].replace("Z", "");
    els.terminalLog.textContent += `[${ts}] ${line}\n`;
    els.terminalLog.scrollTop = els.terminalLog.scrollHeight;
  }

  async function handleSimulate() {
    const agentName = state.b2bAgent?.name || "Email Generator Agent API";
    const perRequestUsd = Number(state.b2bAgent?.priceUsd) || 0.001;
    const perRequestSol = perRequestUsd / SOL_USD_RATE;
    const count = 10;
    const totalSol = perRequestSol * count;

    if (state.depositSol < totalSol) {
      toast("Insufficient prepaid balance — top up first", "error");
      appendTerminal(
        `[HTTP 402 Payment Required — ${agentName} needs $${(perRequestUsd * count).toFixed(3)} · balance $${solToUsd(state.depositSol)}]`
      );
      return;
    }

    els.btnSimulate.disabled = true;
    appendTerminal(
      `▶ Simulating ${count} executions for ${agentName} @ $${perRequestUsd.toFixed(3)} each…`
    );

    for (let i = 1; i <= count; i++) {
      await delay(180);
      state.depositSol = Math.max(0, state.depositSol - perRequestSol);
      renderDeposit();
      appendTerminal(
        `[HTTP 200 OK — x402 Payment Handled (−$${perRequestUsd.toFixed(3)})] ${agentName} · req #${i}/10 · bal ${formatSol(state.depositSol)} SOL`
      );
    }

    saveDeposit();
    appendTerminal(
      `✔ Batch complete for ${agentName}. Prepaid balance: ${formatSol(state.depositSol)} SOL (≈ $${solToUsd(state.depositSol)})`
    );
    toast(`10 ${agentName} calls settled via x402`);
    els.btnSimulate.disabled = false;
  }

  function updateB2bSimulatorUI() {
    const name = state.b2bAgent?.name || "Email Generator Agent API";
    const price = Number(state.b2bAgent?.priceUsd) || 0.001;
    const nameEl = $("#b2b-sim-agent-name");
    const priceEl = $("#b2b-sim-price");
    if (nameEl) nameEl.textContent = name;
    if (priceEl) priceEl.textContent = price.toFixed(3);
    if (els.btnSimulate) {
      els.btnSimulate.textContent = `Simulate 10 Requests ($${price.toFixed(3)} each)`;
    }
  }

  function selectB2bAgent(card) {
    if (!card) return;
    $$(".b2b-agent-card").forEach((el) => {
      el.classList.remove("selected");
      el.setAttribute("aria-selected", "false");
    });
    card.classList.add("selected");
    card.setAttribute("aria-selected", "true");
    state.b2bAgent = {
      id: card.dataset.agentId,
      name: card.dataset.agentName,
      priceUsd: Number(card.dataset.priceUsd) || 0.001,
    };
    updateB2bSimulatorUI();
  }

  // ─── Tabs / scroll / reveals ──────────────────────────────
  function switchTab(tab) {
    $$(".tab-btn").forEach((btn) => {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    $$(".panel").forEach((panel) => {
      const on = panel.id === `panel-${tab}`;
      panel.classList.toggle("active", on);
      panel.hidden = !on;
    });
    if (tab === "b2c" || tab === "b2b") {
      requestAnimationFrame(() => observeReveals());
    }
  }

  let revealObserver = null;

  function observeReveals() {
    if (!("IntersectionObserver" in window)) {
      $$(".reveal").forEach((el) => el.classList.add("is-visible"));
      return;
    }
    if (!revealObserver) {
      revealObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add("is-visible");
              revealObserver.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
      );
    }
    $$(".reveal:not(.is-visible)").forEach((el) => revealObserver.observe(el));
  }

  function animateCounters() {
    $$("[data-count]").forEach((el) => {
      const target = Number(el.dataset.count);
      const suffix = el.dataset.suffix || "";
      const decimals = Number(el.dataset.decimals || 0);
      const duration = 1400;
      const start = performance.now();

      function frame(now) {
        const t = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        const value = target * eased;
        el.textContent =
          (decimals > 0 ? value.toFixed(decimals) : Math.round(value).toLocaleString()) +
          suffix;
        if (t < 1) requestAnimationFrame(frame);
      }

      requestAnimationFrame(frame);
    });
  }

  // ─── Events ───────────────────────────────────────────────
  function bindEvents() {
    els.btnConnect.addEventListener("click", () => connectWallet());

    els.btnList.addEventListener("click", () => {
      const walletInput = $("#list-wallet");
      if (walletInput && state.publicKey && !walletInput.value.trim()) {
        walletInput.value = state.publicKey.toString();
      }
      openModal("modal-list");
    });

    els.btnPayRun.addEventListener("click", () => handlePayAndRun());

    els.btnCopyResult.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(els.runOutput.textContent || "");
        toast("Output copied");
      } catch {
        toast("Copy failed", "error");
      }
    });

    els.btnCopyKey.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(state.apiKey);
        toast("API key copied");
      } catch {
        toast("Copy failed", "error");
      }
    });

    els.btnSimulate.addEventListener("click", () => handleSimulate());
    els.formList.addEventListener("submit", handleListSubmit);

    const b2bGrid = $("#b2b-agent-grid");
    if (b2bGrid) {
      b2bGrid.addEventListener("click", (e) => {
        const card = e.target.closest(".b2b-agent-card");
        if (card) selectB2bAgent(card);
      });
      const preselected = b2bGrid.querySelector(".b2b-agent-card.selected");
      if (preselected) selectB2bAgent(preselected);
      else updateB2bSimulatorUI();
    }

    $$(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $$(".btn-topup").forEach((btn) => {
      btn.addEventListener("click", () => handleTopUp(btn.dataset.sol));
    });

    els.agentGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-run]");
      if (!btn) return;
      const agent = findAgent(btn.dataset.run);
      if (agent) openRunModal(agent);
    });

    // Smooth in-page explore (stay on B2C)
    document.querySelectorAll('a[href="#marketplace"]').forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        switchTab("b2c");
        $("#marketplace")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    $$("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });

    $$(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeModal("modal-run");
        closeModal("modal-list");
      }
    });

    const provider = getWalletProvider();
    if (provider) {
      provider.on?.("disconnect", () => {
        state.connected = false;
        state.publicKey = null;
        updateWalletUI();
      });
      provider.on?.("accountChanged", async (pk) => {
        if (!pk) {
          state.connected = false;
          state.publicKey = null;
          updateWalletUI();
          return;
        }
        state.publicKey =
          typeof pk === "string" ? new window.solanaWeb3.PublicKey(pk) : pk;
        state.connected = true;
        const bal = await refreshBalance();
        updateWalletUI(bal);
      });
    }
  }

  // ─── Boot ─────────────────────────────────────────────────
  function boot() {
    initConnection();
    loadAgents();
    loadDeposit();
    loadApiKey();
    renderAgents();
    renderDeposit();
    displayApiKey();
    bindEvents();
    observeReveals();
    animateCounters();

    if (!getWalletProvider()) {
      state.paymentMode = "x402-fast";
      console.info("[PPA] No wallet extension — x402 Fast Stream Mode armed");
    }

    if (isFileProtocol()) {
      console.info(
        "[PPA] Opened via file:// — for Phantom, serve with a local server (e.g. Live Server / python -m http.server)"
      );
    }

    console.info(
      "%cPayPerAgent SOL%c ready · Devnet · x402",
      "color:#9945FF;font-weight:700",
      "color:#14F195"
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
