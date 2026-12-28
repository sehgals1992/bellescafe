// Belles Café: order online. Same menu, choices, take-offs, add-ons and deals as the Belles app (menu.json is built from the app's menu).
// The order goes to the Belles order service; the kitchen sees it as a docket. Payment is at the counter.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") el.className = v; else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, ""); else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat(2).filter(k => k != null && k !== false));
  const money = v => "$" + v.toFixed(2);
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const q = new URLSearchParams(location.search);
  // The live service. On this computer only, ?api=… points the page at a test service.
  const API = (local && q.get("api")) || "https://api.bellescafe.com.au";
  if (q.get("test")) sessionStorage.setItem("belles.test", q.get("test"));      // staff test key: lets a test order through while ordering is closed
  const TEST = sessionStorage.getItem("belles.test") || "";
  const QUIET = new Set(["bread-b", "bread-s", "bread-f", "wrap", "side", "size", "milk", "sugar", "sm-milk", "sm-milk-plant", "shake-size"]);
  const SHORT = [["lemon-chive hollandaise", "hollandaise"]];      // the kitchen's short words
  const KEEP = ["BBQ", "Caesar", "Greek", "Earl", "Fit ", "Vegemite"];
  const lower = s => KEEP.some(k => s.startsWith(k)) ? s : s.charAt(0).toLowerCase() + s.slice(1);

  let M = null, byId = {}, cart = [], shop = { open: false, busy: 0, reached: false }, cat = null, tracking = null, timer = null;
  const save = () => localStorage.setItem("belles.cart", JSON.stringify(cart));

  // ---------- the same sums as the app
  const groupsOf = it => it.groups.map(g => M.groups[g]).filter(Boolean);
  function tidy(it, opts) {
    let out = [...opts];
    for (const g of groupsOf(it)) {
      if (!g.needs) continue;
      const mine = g.opts.map(o => o.id);
      if (!out.includes(g.needs)) out = out.filter(o => !mine.includes(o));
      else if (!out.some(o => mine.includes(o))) out.push(mine[0]);
    }
    return out;
  }
  const defaults = it => tidy(it, groupsOf(it).filter(g => !g.needs).flatMap(g => g.pre.length ? g.pre : (g.multi ? [] : [g.opts[0].id])));
  const shown = (it, opts) => groupsOf(it).filter(g => !g.needs || opts.includes(g.needs));
  function picks(line) {
    const it = byId[line.id], out = [];
    for (const g of shown(it, line.opts)) {
      const picked = g.opts.filter(o => line.opts.includes(o.id));
      const gifts = new Set([...picked].sort((a, b) => b.price - a.price).slice(0, g.free).map(o => o.id));
      for (const o of picked) out.push({ g, o, price: gifts.has(o.id) ? 0 : o.price });
    }
    return out;
  }
  function comes(it, opts) {
    const chosen = groupsOf(it).flatMap(g => g.opts.filter(o => opts.includes(o.id)));
    const off = new Set(chosen.flatMap(o => o.swaps));
    return it.comes.filter(c => !off.has(c)).concat(chosen.flatMap(o => o.brings));
  }
  const unit = line => byId[line.id].price + picks(line).reduce((s, p) => s + p.price, 0);
  const base = line => byId[line.id].price + picks(line).filter(p => p.g.abs).reduce((s, p) => s + p.price, 0);
  // Protein and calories for the dish as it is now: every choice, take-off and add-on counted, then rounded the way the printed menu rounds
  // (protein x 0.95 rounded down, calories to the nearest 10, a half going to the even ten). An untouched dish shows the printed figures.
  const change = (it, oid) => { const n = M.nutr && M.nutr[it.id]; return n ? (n.opt[oid] || (M.extra && M.extra[oid]) || null) : null; };
  const even10 = v => { const x = v / 10, f = Math.floor(x), d = x - f; return (d > 0.5 || (d === 0.5 && f % 2 === 1) ? f + 1 : f) * 10; };
  const macro = line => {
    const it = byId[line.id]; if (!it.pro) return null;
    const n = M.nutr && M.nutr[it.id], ps = picks(line);
    if (!n) return { pro: it.pro + ps.reduce((s, p) => s + p.o.pro, 0), cal: it.cal + ps.reduce((s, p) => s + p.o.cal, 0), base: true };
    let pro = n.pro, cal = n.cal;
    for (const id of new Set(ps.map(p => p.o.id))) { const d = change(it, id); if (d) { pro += d[0]; cal += d[1]; } }
    const on = comes(it, line.opts);
    for (const r of new Set(line.removed)) if (on.includes(r) && n.off[r]) { pro -= n.off[r][0]; cal -= n.off[r][1]; }
    const out = { pro: Math.floor(Math.max(0, pro) * 0.95 + 1e-9), cal: even10(Math.max(0, cal)) };
    out.base = out.pro === it.pro && out.cal === it.cal;
    return out;
  };
  // "+60 cal", "−120 cal", or "same cal" for a change known to be nil (olive oil for the cooking oil)
  const calTag = d => { if (!d) return ""; const c = Math.round(d[1] / 5) * 5; if (c === 0) return Math.abs(d[1]) < 0.5 && Math.abs(d[0]) < 0.05 ? "same cal" : ""; return (c > 0 ? "+" : "−") + Math.abs(c) + " cal"; };
  function details(line) {
    const it = byId[line.id], ps = picks(line), on = comes(it, line.opts);
    return [
      ...ps.filter(p => !p.g.addon).map(p => ({ t: p.o.label || p.o.name, price: Math.max(0, p.price), k: "choice", g: p.g, o: p.o })),
      ...line.removed.filter(r => on.includes(r)).map(r => ({ t: "No " + lower(r), price: 0, k: "off" })),
      ...ps.filter(p => p.g.addon).map(p => ({ t: p.o.label || p.o.name, price: p.price, k: "add", gift: p.price === 0 && p.o.price > 0 })),
    ];
  }
  function kitchenDetails(line) {
    return details(line).filter(d => !(d.k === "choice" && QUIET.has(d.g.id) && (d.g.pre[0] || d.g.opts[0].id) === d.o.id)).map(d => {
      let t = d.t;
      for (const [long, brief] of SHORT) { const i = t.toLowerCase().indexOf(long); if (i >= 0) t = t.slice(0, i) + (t[i] === t[i].toUpperCase() ? brief[0].toUpperCase() + brief.slice(1) : brief) + t.slice(i + long.length); }
      return { t, k: d.k };
    });
  }
  const fits = (spec, u) => {
    const plus = spec.indexOf("+"), bang = spec.indexOf("!");
    if (plus > 0) return u.id === spec.slice(0, plus) && u.opts.includes(spec.slice(plus + 1));
    if (bang > 0) return u.id === spec.slice(0, bang) && !u.opts.includes(spec.slice(bang + 1));
    return u.id === spec;
  };
  function bill() {
    const sub = cart.reduce((s, l) => s + unit(l) * l.qty, 0);
    let units = cart.flatMap(l => Array.from({ length: l.qty }, () => ({ id: l.id, opts: l.opts, base: base(l) })));
    const live = M.deals.filter(d => !d.morning || new Date().getHours() < 10), hits = [];
    const dearest = (part, skip) => { let best = -1; units.forEach((u, i) => { if (i !== skip && part.some(s => fits(s, u)) && (best < 0 || u.base > units[best].base)) best = i; }); return best; };
    for (;;) {
      let pick = null;
      for (const d of live) {
        const a = dearest(d.parts[0], -1); if (a < 0) continue;
        const b = dearest(d.parts[1], a); if (b < 0) continue;
        const saving = d.pair ? units[a].base + units[b].base - d.price : units[b].base - d.price;
        if (saving > 0.004 && (!pick || saving > pick.saving)) pick = { d, a, b, saving };
      }
      if (!pick) break;
      hits.push({ name: pick.d.name, saving: pick.saving });
      units = units.filter((_, i) => i !== pick.a && i !== pick.b);
    }
    const saving = hits.reduce((s, x) => s + x.saving, 0);
    return { sub, hits, saving, total: Math.max(0, sub - saving) };
  }

  // ---------- the menu
  function renderMenu() {
    const chips = $("#chips"), list = $("#dishes");
    fill(chips, ...M.cats.map(c => h("button", { class: c === cat ? "on" : "", type: "button", "aria-pressed": c === cat ? "true" : "false", onclick: () => { cat = c; renderMenu(); $("#menu-top").scrollIntoView({ block: "start" }); } }, c)));
    const note = M.notes[cat];
    fill(list, 
      h("h2", {}, cat), note ? h("p", { class: "sn" }, note) : null,
      h("ul", { class: "dishes" }, M.items.filter(i => i.cat === cat).map(it => h("li", { class: "dish pick" },
        h("button", { type: "button", class: "dishbtn", onclick: () => openDish(it) },
          h("span", { class: "row" }, h("span", { class: "nm" }, it.name, it.diet.map(d => h("span", { class: "tag t-" + d.toLowerCase() }, d)), it.fuel && it.section === "food" ? h("span", { class: "tag t-fuel" }, "FUEL") : null), h("span", { class: "pr" }, money(it.price))),
          it.desc ? h("span", { class: "ds" }, it.desc) : null,
          it.pro ? h("span", { class: "mc" }, h("span", { class: "macro" }, h("b", {}, it.pro + "g protein"), " · " + it.cal + " cal")) : null,
          h("span", { class: "plus", "aria-hidden": "true" }, "+"))))));
  }

  // ---------- one dish: choose, take off, add
  function openDish(it, editIndex = -1) {
    const editing = editIndex >= 0 ? cart[editIndex] : null;
    const st = { opts: editing ? tidy(it, editing.opts) : defaults(it), removed: editing ? [...editing.removed] : [], qty: editing ? editing.qty : 1 };
    const dlg = $("#dish"), body = $("#dish-body");
    const line = () => ({ id: it.id, opts: st.opts, removed: st.removed.filter(r => comes(it, st.opts).includes(r)), qty: st.qty });
    function pick(g, o) {
      if (g.multi) st.opts = st.opts.includes(o.id) ? st.opts.filter(x => x !== o.id) : [...st.opts, o.id];
      else st.opts = [...st.opts.filter(x => !g.opts.some(y => y.id === x)), o.id];
      st.opts = tidy(it, st.opts); draw();
    }
    function group(g, paid) {
      return h("fieldset", { class: "grp" + (g.multi ? " multi" : "") }, h("legend", {}, (g.addon ? "Add · " : "") + g.title),
        h("div", { class: "opts" }, g.opts.map(o => {
          const on = st.opts.includes(o.id);
          const tag = g.abs ? money(it.price + o.price) : o.price > 0 ? (on && paid[o.id] === 0 ? "no extra cost" : "+" + money(o.price)) : (g.multi && g.opts.some(x => x.price > 0) ? "no charge" : "");
          const kcal = it.pro ? calTag(change(it, o.id)) : "";
          return h("button", { type: "button", class: "opt" + (on ? " on" : ""), "aria-pressed": on ? "true" : "false", onclick: () => pick(g, o) }, g.multi ? h("span", { class: "box", "aria-hidden": "true" }, on ? "✓" : "") : null, h("span", { class: "on-name" }, o.name), tag ? h("span", { class: "opr" }, tag) : null, kcal ? h("span", { class: "okc" }, kcal) : null);
        })));
    }
    function draw() {
      const l = line(), paid = Object.fromEntries(picks(l).map(p => [p.o.id, p.price])), groups = shown(it, st.opts), on = comes(it, st.opts), m = macro(l);
      const adds = groups.filter(g => g.addon), anyAdd = adds.some(g => g.free > 0 || g.opts.some(o => st.opts.includes(o.id)));
      fill(body, 
        it.photo ? h("img", { class: "dphoto", src: "img/dish-" + it.photo + ".jpg", alt: "" }) : null,
        h("h2", { id: "dish-title" }, it.name),
        it.desc ? h("p", { class: "ds" }, it.desc) : null,
        M.cautions && M.cautions[it.id] ? h("p", { class: "warn" }, M.cautions[it.id]) : null,
        ["Burgers", "Wraps", "Sandwiches", "Chicken parmis", "Something sweet"].includes(it.cat) && M.notes[it.cat] ? h("p", { class: "sn" }, M.notes[it.cat]) : null,
        m ? h("p", { class: "mc" }, h("span", { class: "macro" }, h("b", {}, m.pro + "g protein"), " · " + m.cal + " cal"), h("small", {}, m.base ? " The numbers change as you choose, take off or add." : " Your version. As it comes: " + it.pro + "g protein, " + it.cal + " cal.")) : null,
        groups.filter(g => !g.addon && !g.needs).flatMap(g => [group(g, paid), ...groups.filter(d => d.needs && g.opts.some(o => o.id === d.needs)).map(d => group(d, paid))]),
        on.length ? h("details", { class: "fold", open: st.removed.length > 0 }, h("summary", {}, h("b", {}, "What's on it"), h("span", {}, on.join(", ")), h("u", {}, "Take something off")),
          h("div", { class: "opts" }, on.map(c => { const off = st.removed.includes(c); return h("button", { type: "button", class: "opt take" + (off ? " off" : ""), "aria-pressed": off ? "true" : "false", onclick: () => { st.removed = off ? st.removed.filter(x => x !== c) : [...st.removed, c]; draw(); } }, h("span", { class: "box", "aria-hidden": "true" }, off ? "✕" : "✓"), h("span", { class: "on-name" }, off ? "No " + lower(c) : c), (() => { const n = M.nutr && M.nutr[it.id], d = n && n.off[c], t = d ? calTag([-d[0], -d[1]]) : ""; return t && t !== "same cal" ? h("span", { class: "okc" }, t) : null; })()); }))) : null,
        adds.length ? h("details", { class: "fold", open: anyAdd || st.addOpen }, h("summary", { onclick: () => { st.addOpen = true; } }, h("b", {}, "Add something"), h("span", {}, "Egg, avocado, bacon, halloumi, chicken, sauces and more"), h("u", {}, "See add-ons")), adds.map(g => group(g, paid))) : null,
        h("p", { class: "fine" }, "We handle gluten, egg, milk, peanuts, tree nuts, soy, sesame and fish. Please tell our team about allergies."));
      $("#dish-qty").textContent = st.qty;
      $("#dish-add").textContent = (editing ? "Update" : "Add to order") + " · " + money(unit(l) * st.qty);
    }
    $("#dish-less").onclick = () => { if (st.qty > 1) { st.qty--; draw(); } };
    $("#dish-more").onclick = () => { if (st.qty < 9) { st.qty++; draw(); } };
    $("#dish-add").onclick = () => {
      const l = line(), same = cart.findIndex((c, i) => i !== editIndex && c.id === l.id && [...c.opts].sort().join() === [...l.opts].sort().join() && [...c.removed].sort().join() === [...l.removed].sort().join());
      if (editing) { cart[editIndex] = l; if (same >= 0) { cart[same].qty += l.qty; cart.splice(editIndex, 1); } } else if (same >= 0) cart[same].qty += l.qty; else cart.push(l);
      save(); dlg.close(); renderCart();
    };
    draw(); dlg.showModal(); body.scrollTop = 0;
  }

  // ---------- your order
  function lineView(l, i) {
    const d = details(l), plain = d.filter(x => x.k === "choice" && !x.price).map(x => x.t), offs = d.filter(x => x.k === "off").map(x => x.t), paid = d.filter(x => x.k === "add" || x.price > 0), m = macro(l);
    return h("li", { class: "cl" },
      h("div", { class: "row" }, h("b", { class: "nm" }, byId[l.id].long), h("span", { class: "pr" }, money(unit(l) * l.qty))),
      plain.length ? h("p", { class: "ds" }, plain.join(" · ")) : null,
      offs.length ? h("p", { class: "off" }, offs.join(" · ")) : null,
      paid.map(p => h("p", { class: "paid" }, p.t + " ", h("b", {}, p.gift ? "no extra cost" : p.price > 0 ? "+" + money(p.price) : "no charge"))),
      m ? h("p", { class: "mc" }, h("span", { class: "macro" }, h("b", {}, m.pro + "g protein"), " · " + m.cal + " cal")) : null,
      h("div", { class: "qty" },
        h("button", { type: "button", "aria-label": l.qty === 1 ? "Remove " + byId[l.id].long : "One less", onclick: () => { if (--l.qty <= 0) cart.splice(i, 1); save(); renderCart(); } }, l.qty === 1 ? "✕" : "−"),
        h("span", {}, l.qty), h("button", { type: "button", "aria-label": "One more", onclick: () => { if (l.qty < 9) l.qty++; save(); renderCart(); } }, "+"),
        h("button", { type: "button", class: "link", onclick: () => openDish(byId[l.id], i) }, "Change")));
  }
  function renderCart() {
    const box = $("#cart"), n = cart.reduce((s, l) => s + l.qty, 0), b = M ? bill() : { total: 0, hits: [], saving: 0 };
    $("#cart-count").textContent = n; $("#cartbar").hidden = n === 0 || !!tracking; $("#cartbar-total").textContent = money(b.total);
    if (tracking) return renderTrack();
    if (!n) { fill(box, h("h2", {}, "Your order"), h("p", { class: "ds" }, "Nothing here yet. Tap a dish to add it.")); return; }
    const closed = !shop.open && !TEST;
    fill(box, 
      h("h2", {}, "Your order"),
      h("ul", { class: "lines" }, cart.map(lineView)),
      b.hits.map(x => h("p", { class: "deal" }, h("b", {}, x.name), h("span", {}, "−" + money(x.saving)))),
      h("label", { class: "fld" }, "Your name", h("input", { id: "o-name", type: "text", autocomplete: "given-name", maxlength: "40", value: localStorage.getItem("belles.name") || "", oninput: e => localStorage.setItem("belles.name", e.target.value) })),
      h("div", { class: "seg", role: "group", "aria-label": "Pickup or dine in" },
        h("button", { type: "button", id: "o-pickup", class: "on", "aria-pressed": "true", onclick: () => place("pickup") }, "Pickup"),
        h("button", { type: "button", id: "o-dinein", "aria-pressed": "false", onclick: () => place("dinein") }, "Dine in")),
      h("label", { class: "fld", id: "o-table-wrap", hidden: true }, "Table number", h("input", { id: "o-table", type: "text", inputmode: "numeric", maxlength: "2" })),
      h("label", { class: "fld" }, "Note for your order (optional)", h("input", { id: "o-note", type: "text", maxlength: "120" })),
      h("div", { class: "tot" }, h("span", {}, "Total · GST included", b.saving > 0 ? h("em", {}, "You save " + money(b.saving)) : null), h("b", {}, money(b.total))),
      closed ? h("p", { class: "closed", role: "status" }, shop.reached ? "Online ordering is not open yet. You can build your order, but it cannot be sent." : "Online ordering is not available right now.") : null,
      h("button", { type: "button", id: "o-send", class: "btn red wide", disabled: closed, onclick: send }, "Place order · pay at the counter"),
      h("p", { class: "fine", id: "o-msg", role: "alert" }, TEST ? "Staff test order." : ""));
  }
  function place(kind) {
    const dine = kind === "dinein";
    $("#o-pickup").className = dine ? "" : "on"; $("#o-dinein").className = dine ? "on" : "";
    $("#o-pickup").setAttribute("aria-pressed", dine ? "false" : "true"); $("#o-dinein").setAttribute("aria-pressed", dine ? "true" : "false");
    $("#o-table-wrap").hidden = !dine; if (dine) $("#o-table").focus();
  }
  let pendingId = "";      // kept until the kitchen has the order, so "try again" re-sends the same order rather than a second one
  async function send() {
    const msg = $("#o-msg"), name = $("#o-name").value.trim(), dine = $("#o-dinein").className === "on", table = ($("#o-table").value || "").replace(/\D/g, "");
    if (!name) { msg.textContent = "Please type your name, so we can call it out."; $("#o-name").focus(); return; }
    if (dine && !table) { msg.textContent = "Please type your table number."; $("#o-table").focus(); return; }
    const b = bill(), mins = Math.max(...cart.map(l => byId[l.id].mins)) + shop.busy;
    const body = { name, place: dine ? "Table " + Number(table) : "Pickup", note: $("#o-note").value.trim(), promised: Date.now() / 1000 + mins * 60, total: b.total, saved: b.saving, deals: b.hits.map(x => x.name),
      client: pendingId || (pendingId = "w-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12)),      // this page's own id for the order: sent twice (a slow network, a second tap), it is still one docket
      lines: cart.map(l => ({ title: byId[l.id].long, qty: l.qty, station: byId[l.id].section, price: unit(l) * l.qty, details: kitchenDetails(l) })) };
    const btn = $("#o-send"); btn.disabled = true; msg.textContent = "Sending your order…";
    try {
      const r = await fetch(API + "/v1/orders", { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, TEST ? { "X-Test-Key": TEST } : {}), body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error === "closed" ? "Online ordering is not open yet." : r.status === 429 ? "A lot of orders are coming from this network right now. Please try again in a minute, or order at the counter." : "We couldn't send your order. Please try again.");
      tracking = { id: j.id, key: j.key, number: j.number, state: "new", name, place: body.place, total: b.total, mins, summary: cart.map(l => (l.qty > 1 ? l.qty + " × " : "") + byId[l.id].long) };
      localStorage.setItem("belles.track", JSON.stringify(tracking)); cart = []; pendingId = ""; save(); renderCart(); poll(); window.scrollTo({ top: 0 });
      // a browser that can notify (not the iPhone's Safari) is asked once, here, straight after the tap that placed the order
      try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch (e) {}
    } catch (e) { btn.disabled = false; msg.textContent = e.message && !/fetch|network/i.test(e.message) ? e.message : "We couldn't send your order. Check your connection and try again."; }
  }

  // ---------- after ordering: how it is going
  function renderTrack() {
    const t = tracking, step = t.state === "new" ? 0 : t.state === "making" ? 1 : 2, gone = t.state === "cancelled", done = t.state === "collected" || gone;
    fill($("#cart"), 
      h("h2", {}, "Order " + t.number),
      h("p", { class: "tbig" + (t.state === "ready" ? " ready" : ""), role: "status", "aria-live": "polite" }, gone ? "Belles cancelled this order. Please ask at the counter." : done ? "Collected. Enjoy!" : t.state === "ready" ? (t.place === "Pickup" ? "It's ready. Come and get it." : "It's ready and on its way to " + t.place.toLowerCase() + ".") : "Thanks, " + t.name + ". We've got your order."),
      done ? null : h("ol", { class: "steps" }, ["Received", "Being made", "Ready"].map((s, i) => h("li", { class: i < step ? "done" : i === step ? "now" : "" }, s))),
      h("p", { class: "ds" }, t.summary.join(" + ")),
      h("p", { class: "tot" }, h("span", {}, t.place + " · pay at the counter"), h("b", {}, money(t.total))),
      t.error ? h("p", { class: "closed" }, "We can't check on your order right now. Please ask at the counter and quote order " + t.number + ".") : null,
      h("button", { type: "button", class: "btn ink wide", onclick: () => { tracking = null; localStorage.removeItem("belles.track"); clearTimeout(timer); document.title = "Order online | Belles Café, Bellerive"; renderCart(); } }, done || t.state === "ready" ? "Start a new order" : "Hide this and order more"));
    document.title = (t.state === "ready" ? "READY · " : "") + "Order " + t.number + " | Belles Café";
  }
  async function poll() {
    clearTimeout(timer); if (!tracking) return;
    const before = tracking.state + "|" + tracking.number + "|" + !!tracking.error;
    try {
      const r = await fetch(API + "/v1/orders/" + tracking.id + "?key=" + tracking.key + "&v=2");
      if (r.status === 404) { tracking.error = true; } else if (r.ok) { const j = await r.json(); tracking.state = j.state; tracking.number = j.number; tracking.error = false; localStorage.setItem("belles.track", JSON.stringify(tracking)); }
    } catch (e) { tracking.error = true; }
    // only redraw when something changed, so the page does not flicker or re-announce itself every few seconds
    if (before !== tracking.state + "|" + tracking.number + "|" + !!tracking.error || !$("#cart .tbig")) renderTrack();
    // the moment it turns ready: a notification, where the browser allows one and the page is not the one being looked at
    if (tracking.state === "ready" && !before.startsWith("ready|")) {
      try { if ("Notification" in window && Notification.permission === "granted" && document.hidden) new Notification("Your order's up, " + tracking.name, { body: "Order " + tracking.number + ". " + (tracking.place === "Pickup" ? "Pick it up at the counter." : "Coming to " + tracking.place.toLowerCase() + "."), icon: "icon-180.png", tag: "belles-" + tracking.id }); } catch (e) {}
    }
    if (tracking && tracking.state !== "collected" && tracking.state !== "cancelled") timer = setTimeout(poll, 4000);
  }

  // ---------- start
  async function start() {
    M = await (await fetch("menu.json")).json();
    M.items.forEach(i => { byId[i.id] = i; });
    cat = M.cats[0];
    try { cart = (JSON.parse(localStorage.getItem("belles.cart")) || []).filter(l => byId[l.id]).map(l => ({ id: l.id, opts: tidy(byId[l.id], l.opts.filter(o => groupsOf(byId[l.id]).some(g => g.opts.some(x => x.id === o)))), removed: l.removed || [], qty: l.qty || 1 })); } catch (e) { cart = []; }
    try { tracking = JSON.parse(localStorage.getItem("belles.track")); } catch (e) { tracking = null; }
    $("#dish-close").onclick = () => $("#dish").close();
    $("#cartbar").onclick = () => $("#cart").scrollIntoView({ behavior: "smooth", block: "start" });
    renderMenu(); renderCart();
    await checkShop(); if (tracking) poll();
    // The kitchen can switch ordering on or off at any time: look again every minute and whenever the page comes back to the front.
    setInterval(checkShop, 60000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) checkShop(); });
  }
  async function checkShop() {
    const was = shop.open + "|" + shop.reached + "|" + shop.busy;
    try { const r = await fetch(API + "/v1/shop"); if (r.ok) { const j = await r.json(); shop = { open: !!j.open, busy: j.busy || 0, reached: true }; } else { shop.reached = false; } } catch (e) { shop.reached = false; }
    const banner = $("#shopline");
    const text = shop.open ? "Online ordering is open. Pay at the counter when you collect." : TEST ? "Staff test mode: orders go to the kitchen screen." : shop.reached ? "Online ordering is not open yet. Browse the menu and build your order; you can send it once we open." : "Online ordering is not available right now.";
    if (banner.textContent !== text) banner.textContent = text;
    banner.className = "shopline " + (shop.open || TEST ? "open" : "shut");
    if (!banner.dataset.seen || was !== shop.open + "|" + shop.reached + "|" + shop.busy) { banner.dataset.seen = "1"; if (!tracking) renderCart(); }
  }
  start().catch(() => { $("#dishes").textContent = "The menu could not be loaded. Please reload the page."; });
})();
