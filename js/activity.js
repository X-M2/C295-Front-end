// Activity detail page: activity.html?id=...
document.addEventListener("DOMContentLoaded", async () => {
  const { esc, icon, status, spotsText, AREAS, longDate, time } = window.ui;
  const api = window.api;
  const content = document.querySelector("[data-content]");
  const id = new URLSearchParams(location.search).get("id");
  let activity = null;

  document.querySelectorAll("[data-icon]").forEach((el) => (el.innerHTML = icon(el.dataset.icon)));


  // ---- event-page helpers -----------------------------------------------------
  // Plain names for where an activity came from (the "source" field set by the n8n import)
  const SOURCES = {
    nss: "Nature Society (Singapore)",
    volunteer: "volunteer.gov.sg",
    "rp-intake": "an organiser, via our submission form",
  };
  // Only organisers using our form give a real number of places and a real deadline.
  // For other sources the site's numbers are placeholders, so don't show them as facts.
  const hasRealSpots = (a) => a.source === "rp-intake" || a.spotsKnown === true;
  const sourceName = (a) => SOURCES[a.source] || (a.source ? String(a.source) : "");
  const signupUrl = (a) => {
    const u = a.externalUrl || (a.contact?.type === "website" ? a.contact.value : "");
    return /^https?:\/\//i.test(String(u || "")) ? String(u) : "";
  };
  const hostOf = (u) => (String(u).match(/^https?:\/\/(?:www\.)?([^\/?#]+)/i) || [, ""])[1];
  const mapUrl = (place) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place}, Singapore`)}`;
  const shortDay = (d) => new Date(d).toLocaleDateString("en-SG", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

  // A programme with several sessions: "until" date from the import, or from the note in the description
  function seriesUntil(a) {
    if (a.sessionsUntil) return a.sessionsUntil;
    const m = String(a.description || "").match(/more sessions until (\d{4}-\d{2}-\d{2})/i);
    return m ? m[1] : null;
  }
  const cleanDescription = (a) => String(a.description || "").replace(/^First session shown\..*?for all dates\.\s*/i, "");

  // "Good to know": use the fields when the import provides them, else look for them in the text.
  function goodToKnow(a) {
    const text = `${a.title || ""} ${a.description || ""}`;
    const found = [];
    const age = a.ageLimit
      || (text.match(/\[R(\d{2})\]/) ? `${text.match(/\[R(\d{2})\]/)[1]} and above` : null)
      || (text.match(/\b(?:aged?\s*)?(\d{1,2})\s*(?:years?(?:\s*old)?|yrs?)?\s*(?:and|&)\s*(?:above|older)\b/i) ? `${text.match(/\b(?:aged?\s*)?(\d{1,2})\s*(?:years?(?:\s*old)?|yrs?)?\s*(?:and|&)\s*(?:above|older)\b/i)[1]} and above` : null)
      || (text.match(/\b(\d{2})\+/) ? `${text.match(/\b(\d{2})\+/)[1]} and above` : null);
    const price = text.match(/(?:S\$|\$)\s?\d+(?:\.\d{2})?/);
    const cost = a.cost || (/\bfree\b/i.test(text) ? "Free" : price ? price[0].replace(/\s/g, "") : null);
    const bringM = text.match(/[^.]*\b(?:bring|wear)\b[^.]*\./i);
    const bring = a.whatToBring || (bringM ? bringM[0].trim() : null);
    if (age) found.push(["Age", age]);
    if (cost) found.push(["Cost", cost]);
    if (bring) found.push(["Bring / wear", bring]);
    const missing = [!age && "age limit", !cost && "cost", !bring && "what to bring"].filter(Boolean);
    return { found, missing };
  }

  // Calendar file (.ics) for "Add to calendar"
  function icsFor(a) {
    const z = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const t = (s) => String(s || "").replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, "\\n");
    return [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//C295//Activities//EN", "BEGIN:VEVENT",
      `UID:${a.id}@c295`, `DTSTAMP:${z(new Date())}`, `DTSTART:${z(a.startsAt)}`, `DTEND:${z(a.endsAt)}`,
      `SUMMARY:${t(a.title)}`, `LOCATION:${t(a.location)}`,
      `DESCRIPTION:${t(`${cleanDescription(a)}${signupUrl(a) ? `\n\nSign up: ${signupUrl(a)}` : ""}`)}`,
      ...(signupUrl(a) ? [`URL:${signupUrl(a)}`] : []),
      "END:VEVENT", "END:VCALENDAR",
    ].join("\r\n");
  }
  const googleCalUrl = (a) => {
    const z = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(a.title)}&dates=${z(a.startsAt)}/${z(a.endsAt)}&location=${encodeURIComponent(a.location || "")}&details=${encodeURIComponent(signupUrl(a) ? `Sign up: ${signupUrl(a)}` : "")}`;
  };

  function sourceLine(a) {
    const from = sourceName(a);
    const at = a.updatedAt || api.activitiesUpdatedAt?.();
    const when = at ? new Date(at).toLocaleString("en-SG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
    if (!from && !when) return "";
    return `<p class="source-line">${from ? `From ${esc(from)}` : ""}${from && when ? " · " : ""}${when ? `list updated ${esc(when)}` : ""}. Always check the organiser's page before you go.</p>`;
  }

  function draftMessage(a) {
    const s = api.session.get();
    const who = s ? s.name : "[your name]";
    return [
      "Hi,",
      "",
      `I'm ${who}, a student at Republic Polytechnic. I've signed up for ${a.title} on ${longDate(a.startsAt)}, ${time(a.startsAt)}.`,
      "Is there anything I should bring or prepare?",
      "",
      "Thank you,",
      who,
    ].join("\n");
  }

  // The organiser contact link, by contact type. Returns "" if the value is unusable.
  function contactLink(a) {
    const type = a.contact?.type;
    const value = String(a.contact?.value || "").trim();
    if (!value) return "";
    const link = (href, iconName, label) =>
      `<a class="side-link" href="${esc(href)}"${href.startsWith("mailto:") ? "" : ' target="_blank" rel="noopener"'}>${icon(iconName)}${label}</a>`;
    if (type === "website") return ""; // shown as the main "Sign up on …" button instead
    if (type === "whatsapp") {
      const digits = value.replace(/\D/g, "");
      return digits ? link(`https://wa.me/${digits}?text=${encodeURIComponent(draftMessage(a))}`, "chat", "WhatsApp the organiser") : "";
    }
    if (type === "telegram") {
      const user = value.replace(/^@/, "").replace(/^https?:\/\/t\.me\//i, "");
      return /^\w{4,}$/.test(user) ? link(`https://t.me/${user}`, "chat", "Message the organiser on Telegram") : "";
    }
    const subject = `${a.title} (${longDate(a.startsAt)})`;
    return link(`mailto:${encodeURIComponent(value)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(draftMessage(a))}`, "mail", "Email the organiser");
  }

  function going(a) {
    const s = api.session.get();
    const n = a.spotsTaken;
    if (!n) return `<p class="muted">Nobody has joined yet. Be the first.</p>`;
    if (!s) {
      return `<p><strong>${n} RP ${n === 1 ? "student" : "students"}</strong> going.</p>
        <p class="muted small">Sign in to see which of your friends are going.</p>`;
    }
    const friends = a.friendsGoing || [];
    const others = n - friends.length - (a.joined ? 1 : 0);
    return `
      ${friends.length ? `<ul class="people">${friends.map((f) => `<li><span class="avatar" aria-hidden="true">${esc(f[0])}</span>${esc(f)}</li>`).join("")}</ul>` : ""}
      <p class="muted small">${a.joined ? "You, " : ""}${friends.length ? `${friends.length} ${friends.length === 1 ? "friend" : "friends"}` : ""}${friends.length && others > 0 ? " and " : ""}${others > 0 ? `${others} other RP ${others === 1 ? "student" : "students"}` : ""}. Only students who turned on buddy matching are named.</p>`;
  }

  function action(a, st) {
    if (st.ended) return `<p class="muted">This activity has ended.</p>`;
    if (st.joined) {
      return `<p class="going-yes">${icon("check")}You're going</p>
        <button type="button" class="btn btn-block" data-leave>Leave this activity</button>`;
    }
    if (st.full) return `<button type="button" class="btn btn-block" disabled>Full</button><p class="muted small">All ${a.spotsTotal} spots are taken.</p>`;
    if (st.closed) return `<button type="button" class="btn btn-block" disabled>Sign-up closed</button>`;
    const signedIn = !!api.session.get();
    const ext = signupUrl(a);
    return `${ext ? `<a class="btn btn-primary btn-block btn-lg" href="${esc(ext)}" target="_blank" rel="noopener">${icon("link")}Sign up on ${esc(hostOf(ext))}</a>` : ""}
      <button type="button" class="btn ${ext ? "" : "btn-primary btn-lg "}btn-block" data-join>${ext ? "I'm going (tell RP friends)" : "Join"}</button>
      <p class="muted small">${ext ? "Your place is confirmed by the organiser's sign-up page. \"I'm going\" only lets RP friends see you're going." : ""}${signedIn ? "" : `${ext ? " " : ""}You'll sign in first, then come straight back here.`}</p>`;
  }

  function render() {
    const a = activity;
    const st = status(a);
    const area = AREAS[a.area];
    const [wd, dm] = window.ui.posterDate(new Date(a.startsAt));
    const stamp = st.joined ? "Going" : st.full ? "Full" : st.closed ? "Closed" : st.ended ? "Ended" : "";
    const pct = Math.min(100, Math.round((a.spotsTaken / a.spotsTotal) * 100));
    const until = seriesUntil(a);
    const gtk = goodToKnow(a);
    document.title = `${a.title} · ${window.APP_CONFIG.appName}`;

    content.innerHTML = `
      <article class="detail">
        <header class="detail-poster ink-${a.area}">
          ${stamp ? `<span class="stamp" aria-hidden="true">${stamp}</span>` : ""}
          <p class="poster-date" aria-hidden="true"><span>${wd}</span> <span>${dm}</span></p>
          <p class="poster-when"><span class="visually-hidden">${esc(longDate(a.startsAt))}. </span>${esc(window.ui.whenLine(a))}</p>
          <h1 class="poster-title">${esc(a.title)}</h1>
          <p class="poster-where">${esc(a.location)} · ${esc(area.name)}</p>
        </header>

        <div class="detail-grid">
          <div class="detail-main">
            <dl class="facts">
              <div><dt>${icon("calendar")}When</dt><dd>${esc(longDate(a.startsAt))}, ${time(a.startsAt)}–${time(a.endsAt)}
                ${until ? `<span class="series-note">First session. More sessions until ${esc(shortDay(until))}: see the organiser's page for all dates.</span>` : ""}</dd></div>
              <div><dt>${icon("pin")}Where</dt><dd>${esc(a.location)}
                ${a.location && !/^see /i.test(a.location) ? `<a class="map-link" href="${esc(mapUrl(a.location))}" target="_blank" rel="noopener">Open in Google Maps</a>` : ""}</dd></div>
              <div><dt>${icon("flag")}Organiser</dt><dd>${esc(a.organiser)}${a.isSample ? `<span class="badge-sample" title="Made-up demo data">Sample</span>` : ""}</dd></div>
              <div><dt>${icon("people")}Category</dt><dd>${esc(area.name)}</dd></div>
            </dl>

            ${a.photoUrl ? `
            <figure class="detail-photo ink-${a.area}">
              <div class="duotone"><img src="${esc(a.photoUrl)}" alt="" loading="lazy" decoding="async"></div>
              ${a.photoCredit ? `<figcaption>${a.photoCredit.standIn ? "Sample photo, not of this activity. " : ""}Photo: <a href="${esc(a.photoCredit.page)}" target="_blank" rel="noopener">${esc(a.photoCredit.by)}</a>, ${esc(a.photoCredit.licence)}</figcaption>` : ""}
            </figure>` : ""}

            <section class="detail-section" aria-labelledby="about-h">
              <h2 id="about-h">About</h2>
              <p class="prose">${esc(cleanDescription(a))}</p>
            </section>

            <section class="detail-section" aria-labelledby="know-h">
              <h2 id="know-h">Good to know</h2>
              ${gtk.found.length ? `<dl class="know">${gtk.found.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
              ${gtk.missing.length ? `<p class="muted small">${gtk.found.length ? "Not stated" : "The listing doesn't say"}: ${gtk.missing.join(", ")}. Check ${signupUrl(a) ? `<a href="${esc(signupUrl(a))}" target="_blank" rel="noopener">the organiser's page</a>` : "with the organiser"} before you go.</p>` : ""}
            </section>

            <section class="detail-section" aria-labelledby="going-h">
              <h2 id="going-h">Who's going</h2>
              ${going(a)}
            </section>
          </div>

          <aside class="detail-side" aria-label="Sign up">
            <div class="side-panel">
              ${hasRealSpots(a) ? `<div class="row-spots${st.full ? " is-full" : ""}${st.fewLeft ? " is-few" : ""}">
                <span class="spots-text spots-lg">${spotsText(st, a)}</span>
                <span class="meter" aria-hidden="true"><span style="width:${pct}%"></span></span>
                <span class="closes${st.closingSoon ? " is-soon" : ""}">${st.closed ? "Sign-up closed" : esc(st.closesText)}</span>
              </div>` : `<div class="row-spots">
                <span class="spots-text spots-lg">${st.ended ? "Ended" : "Places open"}</span>
                <span class="closes">Places left and sign-up deadline: see the organiser's page.</span>
              </div>`}
              <div class="side-action">${action(a, st)}</div>
              ${contactLink(a)}
              ${st.ended ? "" : `<div class="cal-links">
                <button type="button" class="side-link" data-ics>${icon("calendar")}Add to calendar (.ics)</button>
                <a class="side-link" href="${esc(googleCalUrl(a))}" target="_blank" rel="noopener">${icon("calendar")}Add to Google Calendar</a>
              </div>`}
              ${sourceLine(a)}
            </div>
          </aside>
        </div>
      </article>`;
  }

  content.addEventListener("click", (e) => {
    if (!e.target.closest("[data-ics]") || !activity) return;
    const url = URL.createObjectURL(new Blob([icsFor(activity)], { type: "text/calendar" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: `${activity.title.replace(/[^\w ]+/g, "").trim().slice(0, 50) || "activity"}.ics` });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  content.addEventListener("click", async (e) => {
    const joinBtn = e.target.closest("[data-join]");
    const leaveBtn = e.target.closest("[data-leave]");
    if (!joinBtn && !leaveBtn) return;
    if (joinBtn && !api.session.get()) {
      location.href = `signin.html?next=${encodeURIComponent(`activity.html?id=${encodeURIComponent(id)}&join=1`)}`;
      return;
    }
    const btn = joinBtn || leaveBtn;
    btn.disabled = true;
    btn.textContent = joinBtn ? "Joining…" : "Leaving…";
    try {
      activity = joinBtn ? await api.join(id) : await api.leave(id);
      render();
      if (joinBtn) window.ui.pressStamp(content.querySelector(".detail-poster"));
      window.ui.toast(joinBtn ? `You're going to ${activity.title}.` : `You've left ${activity.title}.`,
        joinBtn ? { label: "Undo", run: () => content.querySelector("[data-leave]")?.click() } : undefined);
    } catch (err) {
      window.ui.toast(err.message);
      render();
    }
  });

  async function load() {
    content.innerHTML = `<div class="detail skeleton-detail"><span></span><span></span><span></span></div>
      <p class="slow-note">Waking up the server. This can take up to a minute the first time.</p>`;
    const stopSlow = window.ui.slowNotice(document.querySelector("[data-detail]"));
    try {
      if (!id) throw new api.ApiError("No activity was chosen.", 400);
      activity = await api.getActivity(id);
      stopSlow();
      render();
      const p = new URLSearchParams(location.search);
      if (p.get("join") === "1") {
        p.delete("join");
        history.replaceState(null, "", `${location.pathname}?${p}`);
        content.querySelector("[data-join]")?.click();
      }
    } catch (err) {
      stopSlow();
      document.title = `Activity not found · ${window.APP_CONFIG.appName}`;
      content.innerHTML = `
        <div class="empty empty-error" role="alert">
          <h1 class="h3">${err.status === 404 || err.status === 400 ? "We couldn't find that activity" : "Couldn't load this activity"}</h1>
          <p>${esc(err.message)}</p>
          <div class="empty-actions">
            ${err.status === 404 || err.status === 400 ? "" : `<button type="button" class="btn btn-solid" data-retry>${icon("retry")}Try again</button>`}
            <a class="btn" href="index.html">See all activities</a>
          </div>
        </div>`;
      content.querySelector("[data-retry]")?.addEventListener("click", load);
    }
  }

  await window.ui.consumeLinkToken();
  window.ui.renderHeader({ page: "browse" });
  load();
});
