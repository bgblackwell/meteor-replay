// Public PostHog project token only. An unconfigured build never sends events.
(() => {
  const token = "phc_BsEbkJcsBjrJCstxwPSc86GxrRMBf7Nz5L8TgUxhoRGU", region = "us";
  const control = document.getElementById("usage-enabled");
  if (location.origin !== "https://meteorreplay.com" || !/^phc_[a-zA-Z0-9_]+$/.test(token)
      || !["us", "eu"].includes(region)) return;
  try {
    const disabled = "mr-no-metrics", visit = "mr-visit";
    const restricted = navigator.globalPrivacyControl || navigator.doNotTrack === "1";
    const allowed = () => !restricted && localStorage.getItem(disabled) !== "1";
    control.checked = allowed();
    control.disabled = !!restricted;
    const options = control.closest("details");
    options.hidden = false;
    options.addEventListener("toggle", () => {
      if (options.open) options.scrollIntoView({block: "start"});
    });
    control.onchange = () => {
      if (control.checked) localStorage.removeItem(disabled);
      else { localStorage.setItem(disabled, "1"); sessionStorage.removeItem(visit); }
      location.reload();
    };
    if (!allowed()) return;
    // A random ID per tab survives night changes but is not a returning-user ID.
    const id = sessionStorage.getItem(visit) || crypto.randomUUID();
    sessionStorage.setItem(visit, id);
    const ua = navigator.userAgent;
    const browser = /Edg/.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox" :
      /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Other";
    const from = document.referrer && new URL(document.referrer).hostname;
    const source = !from ? "direct" : from === location.hostname ? "internal" :
      /(^|\.)reddit\.com$/.test(from) ? "reddit" : /(^|\.)google\.com$/.test(from) ? "google" : "other";
    let night, visible = document.hidden ? null : performance.now(), errors = 0;
    function send(event, fields = {}) {
      try {
        if (!allowed()) return;
        // A meteor's ID says roughly where it was seen, so send it only for Albuquerque's
        // own nights. Nights loaded for any other place carry an observer.
        if (typeof NIGHT === "undefined" || !NIGHT || NIGHT.observer) {
          const {meteor, ...rest} = fields;
          fields = rest;
        }
        const properties = { $process_person_profile: false, $geoip_disable: true,
          browser, device: matchMedia("(pointer: coarse)").matches ? "touch" : "desktop", night, ...fields };
        post(id, event, properties);
      } catch { /* Storage restrictions or blocked analytics must never affect playback. */ }
    }
    function post(distinct_id, event, properties) {
      fetch("https://" + region + ".i.posthog.com/i/v0/e/", {
        method: "POST", credentials: "omit", referrerPolicy: "no-referrer", keepalive: true,
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({api_key: token, distinct_id, event, properties})
      }).catch(() => {});
    }
    // Counts each visitor once a day with no ID from this browser. PostHog turns the IP address,
    // browser and site name into a scrambled ID that changes daily, then drops the IP address.
    // This is its own event because PostHog removes the IP address before the country lookup that
    // visit_opened needs. It needs "Cookieless tracking" on in PostHog, or PostHog drops it.
    let counted = 0;
    function countVisitor() {
      try {
        if (!allowed()) return;
        counted = Date.now();
        post("$posthog_cookieless", "visitor_counted", { $cookieless_mode: true,
          $process_person_profile: false, $geoip_disable: true,
          $raw_user_agent: ua.slice(0, 1000), $host: location.hostname });
      } catch { /* Same as above. */ }
    }
    window.replayMetric = (event, fields) => {
      if (event === "night_ready") night = fields.night;
      send(event, fields);
    };
    // Request only the project-specific country lookup. Standard GeoIP stays disabled.
    send("visit_opened", {source, mr_country_only: true});
    countVisitor();
    addEventListener("error", () => { if (!errors++) send("viewer_error"); });
    function finish() {
      if (visible === null) return;
      const seconds = Math.round((performance.now() - visible) / 1000);
      visible = null;
      if (seconds) send("visible_time", {seconds});
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) finish();
      else {
        visible ??= performance.now();
        // A tab left open and reopened another day is a visitor that day too. Repeats count once.
        if (Date.now() - counted > 3600000) countVisitor();
      }
    });
    addEventListener("pagehide", finish);
    addEventListener("pageshow", () => { if (!document.hidden) visible ??= performance.now(); });
    document.getElementById("menu").addEventListener("change", e => {
      if (e.target.type === "checkbox") send("display_changed", {setting: e.target.id, enabled: e.target.checked});
    });
  } catch { /* Fail closed when storage is unavailable. */ }
})();
