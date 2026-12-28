// Public PostHog project token only. An unconfigured build never sends events.
(() => {
  const token = "phc_BsEbkJcsBjrJCstxwPSc86GxrRMBf7Nz5L8TgUxhoRGU", region = "us";
  const control = document.getElementById("usage-enabled");
  if (location.origin !== "https://meteorreplay.com" || !/^phc_[a-zA-Z0-9_]+$/.test(token)
      || !["us", "eu"].includes(region)) return;
  try {
    const disabled = "mr-no-metrics", visit = "mr-visit";
    // Browsers driven by a script, such as automated tests, never send anything.
    const restricted = navigator.globalPrivacyControl || navigator.doNotTrack === "1" || navigator.webdriver;
    // ?usage=off turns sharing off in this browser, for testing the live site by hand. It leaves the
    // address straight away, so a link copied from the page doesn't turn it off for anyone else.
    const address = new URL(location.href);
    if (address.searchParams.get("usage") === "off") {
      localStorage.setItem(disabled, "1");
      sessionStorage.removeItem(visit);
      address.searchParams.delete("usage");
      history.replaceState(history.state, "", address);
    }
    const allowed = () => !restricted && localStorage.getItem(disabled) !== "1";
    control.checked = allowed();
    control.disabled = !!restricted;
    document.getElementById("usage-options").hidden = false;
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
    function sendCookieless(event, fields = {}) {
      try {
        if (!allowed()) return;
        post("$posthog_cookieless", event, { $cookieless_mode: true,
          $process_person_profile: false, $geoip_disable: true,
          $raw_user_agent: ua.slice(0, 1000), $host: location.hostname, ...fields });
      } catch { /* Same as above. */ }
    }
    let counted = 0;
    function countVisitor() {
      counted = Date.now();
      sendCookieless("visitor_counted");
    }
    // PostHog's Web analytics page only reads $pageview and $pageleave. The real address can hold the
    // coordinates of a chosen place, so send a made-up path that says no more than the night.
    function pageDetails() {
      const query = address.searchParams, date = query.get("night");
      const elsewhere = query.has("city") || /^#(city|point)=/.test(address.hash)
        || (!date && localStorage.getItem("replay-location"));
      const pick = query.get("replay");
      const path = /^[a-z0-9-]{1,60}$/.test(pick ?? "") ? "/hall-of-fame/" + pick : elsewhere ? "/another-place" : /^\d{4}-\d\d-\d\d$/.test(date) ? "/night/" + date : "/";
      const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;   // how an iPad describes itself
      const details = { $current_url: location.origin + path, $pathname: path,
        $referrer: from ? "https://" + from + "/" : "$direct", $referring_domain: from || "$direct",
        $browser: browser,
        $os: /iPhone|iPad/.test(ua) || touchMac ? "iOS" : /Android/.test(ua) ? "Android" :
          /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "Mac OS X" : /Linux|CrOS/.test(ua) ? "Linux" : "Other",
        $device_type: /iPad/.test(ua) || touchMac || (/Android/.test(ua) && !/Mobile/.test(ua)) ? "Tablet" :
          /Mobi/.test(ua) ? "Mobile" : "Desktop" };
      for (const tag of ["utm_source", "utm_medium", "utm_campaign"]) {
        const value = query.get(tag);
        if (value) details[tag] = value.slice(0, 100);
      }
      return details;
    }
    const page = pageDetails();
    window.replayMetric = (event, fields) => {
      if (event === "night_ready") night = fields.night;
      send(event, fields);
    };
    // What the visit opened on: a kind of page, never the place or the meteor.
    const landing = page.$pathname.startsWith("/hall-of-fame/") ? "replay" : address.searchParams.has("meteor") ? "meteor"
      : page.$pathname === "/another-place" ? "place" : page.$pathname === "/" ? "home" : "night";
    // Request only the project-specific country lookup. Standard GeoIP stays disabled.
    send("visit_opened", {source, landing, mr_country_only: true});
    countVisitor();
    sendCookieless("$pageview", page);
    addEventListener("error", () => { if (!errors++) send("viewer_error"); });
    function finish() {
      if (visible === null) return;
      const seconds = Math.round((performance.now() - visible) / 1000);
      visible = null;
      if (!seconds) return;
      send("visible_time", {seconds});
      sendCookieless("$pageleave", {...page, $prev_pageview_pathname: page.$pathname, $prev_pageview_duration: seconds});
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
