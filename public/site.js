const $ = id => document.getElementById(id);
let lang = "ar", authorized = false, configured = false, job = null, timer = null, generation = 0, active = false;
const labels = {
  queued:["في الانتظار","Queued"], claimed:["استلمه Ledo","Claimed"], started:["بدأ التنزيل","Started"],
  downloading:["جارٍ التنزيل","Downloading"], processing:["تجهيز الملف","Processing"], paused:["متوقف مؤقتًا","Paused"],
  completed:["اكتمل","Completed"], error:["تعذّر التنزيل","Failed"], expired:["انتهت المهلة","Expired"], cancelled:["تم الإلغاء","Cancelled"]
};
const messages = {
  setup:["أضف مفتاح Ledo وعنوان الخدمة في ملف .env على الخادم.","Configure the Ledo key and service URL in the server .env file."],
  access:["أدخل رمز الوصول للمتابعة.","Enter the site access code to continue."],
  invalid:["تحقق من الرابط وأعد المحاولة.","Check the URL and try again."],
  clipboard:["تعذر قراءة الحافظة. الصق الرابط يدويًا.","Clipboard unavailable. Paste the link manually."],
  network:["تعذر الاتصال بالخدمة. حاول مجددًا.","Could not reach the service. Try again."],
  local:["الملف على جهاز Ledo المرتبط بالمفتاح. افتحه من ذلك الجهاز.","The file is on the device associated with the Ledo key. Open it on that device."],
  staticHost:["الواجهة ظاهرة، لكن هذه الاستضافة الثابتة لا تشغّل خادم الموقع. ارفع الحزمة على استضافة Node.js واضبط ملف .env هناك.","The page is available, but this static host cannot run the site server. Deploy the package to a Node.js host and configure .env there."]
};
const tr = pair => pair[lang === "ar" ? 0 : 1];
const notice = key => { $("notice").textContent = key ? tr(messages[key] || messages.network) : ""; };
function language(next) {
  lang = next; document.documentElement.lang = lang; document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.querySelectorAll("[data-ar]").forEach(el => { el.textContent = el.dataset[lang]; });
  $("language").textContent = lang === "ar" ? "English" : "العربية";
  $("language").setAttribute("aria-label", lang === "ar" ? "Switch to English" : "التبديل إلى العربية");
  if (job?.data) render(job.data);
  updateAccess();
}
function updateAccess() {
  $("access").hidden = authorized;
  $("submit").disabled = !configured || active;
  if (!configured) notice("setup");
  else if (!authorized) notice("access");
  else notice();
}
async function api(path, method = "GET", data) {
  const response = await fetch(path, { method, credentials:"same-origin", cache:"no-store",
    ...(method === "GET" ? {} : { headers:{"Content-Type":"application/json"}, body:JSON.stringify(data || {}) }),
    signal:AbortSignal.timeout(20000) });
  let result;
  try { result = await response.json(); }
  catch { throw Object.assign(new Error(tr(messages.staticHost)), {code:"STATIC_HOST"}); }
  if (!response.ok) throw Object.assign(new Error(result.error || "Request failed."), {status:response.status});
  return result;
}
function render(data) {
  if (!job) return;
  job.data = data;
  const state = String(data.status || "queued");
  $("status").hidden = false;
  $("state").textContent = labels[state] ? tr(labels[state]) : state;
  $("progress").value = Math.max(0, Math.min(100, Number(data.progress) || 0));
  $("detail").textContent = data.error || (state === "queued" && data.queue_position ? (lang === "ar" ? "ترتيب الانتظار " : "Queue position ") + data.queue_position : state === "completed" ? tr(messages.local) : "");
  $("cancel").hidden = state !== "queued";
  const safe = typeof data.download_url === "string" && /^http:\/\/127\.0\.0\.1:\d{2,5}\/api\/stream\/[A-Za-z0-9_-]+$/.test(data.download_url);
  $("result").hidden = !(state === "completed" && safe);
  if (safe) $("result").href = data.download_url;
  const terminal = ["completed","error","expired","cancelled"].includes(state);
  active = !terminal; $("submit").disabled = !configured || active;
  return terminal;
}
async function poll(version, delay = 2200) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (!job || version !== generation) return;
    try {
      const data = await api("/api/downloads/" + job.id);
      if (version !== generation) return;
      if (!render(data)) poll(version);
    } catch (error) {
      if (version !== generation) return;
      if ([401,404].includes(error.status)) {
        active = false; job = null; authorized = false; $("submit").disabled = !configured;
        $("access").hidden = false; $("detail").textContent = error.message; return;
      }
      $("detail").textContent = tr(messages.network);
      poll(version, 7000);
    }
  }, delay);
}
$("language").addEventListener("click", () => language(lang === "ar" ? "en" : "ar"));
$("paste").addEventListener("click", async () => {
  try { $("url").value = await navigator.clipboard.readText(); $("url").focus(); notice(); }
  catch { notice("clipboard"); }
});
$("kind").addEventListener("change", () => { $("quality").disabled = $("kind").value === "direct"; });
$("download-form").addEventListener("submit", async event => {
  event.preventDefault();
  try { const url = new URL($("url").value); if (!["http:","https:"].includes(url.protocol) || url.username || url.password) throw new Error(); }
  catch { notice("invalid"); return; }
  $("submit").disabled = true; notice();
  try {
    if (!authorized) { await api("/api/session", "POST", {code:$("code").value}); authorized = true; $("access").hidden = true; $("code").value = ""; }
    const data = await api("/api/downloads", "POST", {url:$("url").value.trim(), quality:$("quality").value, kind:$("kind").value});
    generation++; job = {id:data.request_id}; render(data); poll(generation, 500);
    $("status").scrollIntoView({block:"nearest"});
  } catch (error) { $("notice").textContent = error.message || tr(messages.network); }
  finally { $("submit").disabled = !configured || active; }
});
$("cancel").addEventListener("click", async () => {
  if (!job) return;
  const version = generation; $("cancel").disabled = true;
  try {
    const data = await api("/api/downloads/" + job.id, "DELETE");
    if (version !== generation) return;
    generation++; clearTimeout(timer); render(data);
  } catch (error) { $("detail").textContent = error.message; }
  finally { $("cancel").disabled = false; }
});
(async () => {
  try {
    const data = await api("/api/session"); authorized = data.authorized; configured = data.configured; updateAccess();
    if (data.last_request_id) { job = {id:data.last_request_id}; active = true; $("submit").disabled = true; poll(++generation, 100); }
  }
  catch (error) { $("submit").disabled = true; notice(error.code === "STATIC_HOST" ? "staticHost" : "network"); }
})();
