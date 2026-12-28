// Builds the listening kit from the takes: eval/blind/out/kit/ with index.html and MP3s named only X and Y.
// The kit folder can be zipped and sent to listeners; the answer key stays in eval/blind/out/answer-key.json.
//   node --disable-warning=ExperimentalWarning eval/blind/sheet.ts

import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { BARS, MARKERS, SONGS, TASKS } from "./tasks.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = process.env.VIBEMIDI_BLIND_OUT ?? join(HERE, "out")
const KIT = join(OUT, "kit")
const BAR_SECONDS = 4 * 60 / 100

const answerKey = JSON.parse(readFileSync(join(OUT, "answer-key.json"), "utf8")) as Record<string, { X: string; Y: string }>
rmSync(KIT, { recursive: true, force: true })
mkdirSync(join(KIT, "audio"), { recursive: true })

const mp3 = (from: string, to: string) => {
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", from, "-codec:a", "libmp3lame", "-b:a", "192k", to])
}

const ready = TASKS.filter(t => answerKey[t.id] !== undefined && ["vibemidi", "baseline"].every(c => existsSync(join(OUT, "audio", `${t.id}-${c}.wav`))))
for (const song of SONGS.filter(s => ready.some(t => t.song === s.id))) {
    mp3(join(OUT, "audio", `song-${song.id}-original.wav`), join(KIT, "audio", `song-${song.id}.mp3`))
}
for (const task of ready) {
    const key = answerKey[task.id]
    if (key === undefined) {continue}
    for (const side of ["X", "Y"] as const) {mp3(join(OUT, "audio", `${task.id}-${key[side]}.wav`), join(KIT, "audio", `${task.id}-${side}.mp3`))}
}

const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`
const songNumber = new Map(SONGS.map((s, i) => [s.id, i + 1]))
const cards = ready.map((task, i) => ({
    id: task.id,
    index: i + 1,
    song: songNumber.get(task.song) ?? 0,
    songFile: `audio/song-${task.song}.mp3`,
    request: task.request,
    where: `${task.scope.fromBar}~${task.scope.toBar}마디 (${time((task.scope.fromBar - 1) * BAR_SECONDS)}~${time(task.scope.toBar * BAR_SECONDS)})`,
}))
const sections = MARKERS.map((m, i) => {
    const end = (MARKERS[i + 1]?.bar ?? BARS + 1) - 1
    return `${m.label} = ${m.bar}~${end}마디 (${time((m.bar - 1) * BAR_SECONDS)}~${time(end * BAR_SECONDS)})`
}).join(", ")

const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>미디 수정 블라인드 청취 평가</title>
<style>
:root { --ink: #1d1d1f; --muted: #6e6e73; --line: #e3e3e8; --accent: #3b5bdb; --bg: #fafafa; --card: #fff; }
* { box-sizing: border-box; }
body { margin: 0; font: 15px/1.6 -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: var(--ink); background: var(--bg); }
main { max-width: 820px; margin: 0 auto; padding: 32px 20px 80px; }
h1 { font-size: 24px; margin: 0 0 8px; }
h2 { font-size: 18px; margin: 0; }
.lead { color: var(--muted); margin: 0 0 24px; }
section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 20px 22px; margin: 0 0 18px; }
ol.how { margin: 8px 0 0; padding-left: 20px; }
label.field { display: block; margin: 10px 0 4px; font-weight: 600; }
input[type=text], select, textarea { font: inherit; width: 100%; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: #fff; }
textarea { min-height: 60px; resize: vertical; }
.request { font-size: 17px; font-weight: 600; margin: 10px 0 2px; }
.where { color: var(--muted); font-size: 13px; margin-bottom: 12px; }
.players { display: grid; grid-template-columns: 64px 1fr; gap: 8px 12px; align-items: center; margin: 8px 0 16px; }
.players b { font-size: 14px; }
audio { width: 100%; height: 36px; }
table { border-collapse: collapse; width: 100%; margin: 4px 0 12px; }
th, td { border-bottom: 1px solid var(--line); padding: 8px 6px; text-align: center; font-size: 14px; }
th:first-child, td:first-child { text-align: left; width: 38%; }
th { font-weight: 600; color: var(--muted); font-size: 13px; }
.scale { display: flex; gap: 4px; justify-content: center; flex-wrap: wrap; }
.scale label { display: inline-flex; flex-direction: column; align-items: center; font-size: 12px; color: var(--muted); cursor: pointer; min-width: 30px; }
.choice { display: flex; gap: 14px; flex-wrap: wrap; margin: 6px 0 12px; }
.choice label { cursor: pointer; }
.q { font-weight: 600; margin: 12px 0 2px; }
.badge { display: inline-block; font-size: 12px; color: var(--muted); border: 1px solid var(--line); border-radius: 99px; padding: 1px 9px; margin-left: 6px; vertical-align: 2px; }
.done .badge { color: #2b8a3e; border-color: #b2f2bb; }
.bar { position: sticky; bottom: 0; background: rgba(250,250,250,.95); border-top: 1px solid var(--line); padding: 12px 20px; display: flex; gap: 12px; align-items: center; justify-content: center; }
button { font: inherit; padding: 9px 18px; border-radius: 8px; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; }
button.ghost { background: transparent; color: var(--accent); }
#progress { color: var(--muted); }
</style>
</head>
<body>
<main>
<h1>미디 수정 블라인드 청취 평가</h1>
<p class="lead">AI에게 말로 곡 수정을 부탁한 결과를 비교합니다. 과제마다 같은 요청을 두 가지 방식(X, Y)으로 처리했습니다. 어느 쪽이 어떤 방식인지는 과제마다 무작위로 섞여 있습니다.</p>

<section>
<h2>하는 법</h2>
<ol class="how">
<li>가능하면 헤드폰으로 들어 주세요. 소요 시간은 20~30분입니다.</li>
<li>과제마다 <b>원곡</b>을 먼저 듣고, <b>X</b>와 <b>Y</b>를 원하는 만큼 반복해 들어 주세요.</li>
<li>요청된 구간뿐 아니라 <b>다른 부분이 망가지지 않았는지</b>도 들어 주세요.</li>
<li>답은 이 브라우저에 자동 저장됩니다. 다 끝나면 맨 아래 <b>결과 파일 저장</b>을 눌러 그 파일을 보내 주세요.</li>
</ol>
<p class="where" style="margin-top:12px">모든 곡은 16마디(약 38초)이고, 구간 이름은 ${sections}입니다. 소리는 단순한 신시사이저라 원곡 자체의 음색은 평가하지 않습니다.</p>
<label class="field" for="who">이름 또는 별명</label>
<input type="text" id="who" autocomplete="off">
<label class="field" for="background">음악 경험</label>
<select id="background">
<option value="">선택</option>
<option>취미로 연주하거나 곡을 만든다</option>
<option>음악을 전공했거나 전공 중이다</option>
<option>음악 관련 일을 한다 (작곡, 편곡, 믹싱, 연주 등)</option>
<option>기타</option>
</select>
</section>

<div id="tasks"></div>
</main>
<div class="bar">
<span id="progress"></span>
<button id="save">결과 파일 저장</button>
<button class="ghost" id="reset">처음부터</button>
</div>
<script>
const TASKS = ${JSON.stringify(cards)};
const STORE = "vibemidi-blind-v1";
const state = JSON.parse(localStorage.getItem(STORE) || "{}");
state.answers = state.answers || {};
const save = () => { localStorage.setItem(STORE, JSON.stringify(state)); progress(); };

const scale = (name, low, high) => '<div class="scale">' + [1, 2, 3, 4, 5].map(v =>
  '<label><input type="radio" name="' + name + '" value="' + v + '">' + (v === 1 ? low : v === 5 ? high : v) + '</label>').join("") + '</div>';
const choice = (name, options) => '<div class="choice">' + options.map(([v, text]) =>
  '<label><input type="radio" name="' + name + '" value="' + v + '"> ' + text + '</label>').join("") + '</div>';

const root = document.getElementById("tasks");
for (const t of TASKS) {
  const el = document.createElement("section");
  el.id = "card-" + t.id;
  el.innerHTML =
    '<h2>과제 ' + t.index + ' <span class="badge">곡 ' + t.song + '</span><span class="badge state">미완료</span></h2>' +
    '<div class="request">“' + t.request + '”</div>' +
    '<div class="where">요청한 구간: ' + t.where + '</div>' +
    '<div class="players">' +
      '<b>원곡</b><audio controls preload="none" src="' + t.songFile + '"></audio>' +
      '<b>X</b><audio controls preload="none" src="audio/' + t.id + '-X.mp3"></audio>' +
      '<b>Y</b><audio controls preload="none" src="audio/' + t.id + '-Y.mp3"></audio>' +
    '</div>' +
    '<table><tr><th></th><th>X</th><th>Y</th></tr>' +
      '<tr><td>요청한 대로 바뀌었나요?</td><td>' + scale(t.id + ".followX", "전혀", "완전히") + '</td><td>' + scale(t.id + ".followY", "전혀", "완전히") + '</td></tr>' +
      '<tr><td>결과가 음악적으로 괜찮은가요?</td><td>' + scale(t.id + ".musicX", "나쁨", "좋음") + '</td><td>' + scale(t.id + ".musicY", "나쁨", "좋음") + '</td></tr>' +
      '<tr><td>요청하지 않은 곳(다른 악기, 다른 구간)이 바뀌었나요?</td><td>' +
        choice(t.id + ".sideX", [["0", "아니오"], ["1", "조금"], ["2", "많이"]]) + '</td><td>' +
        choice(t.id + ".sideY", [["0", "아니오"], ["1", "조금"], ["2", "많이"]]) + '</td></tr>' +
    '</table>' +
    '<div class="q">내 곡이라면 어느 쪽을 쓰겠어요?</div>' +
    choice(t.id + ".prefer", [["X", "X"], ["Y", "Y"], ["same", "비슷하다"], ["neither", "둘 다 안 쓴다"]]) +
    '<label class="field" for="' + t.id + '.note">메모 (선택)</label>' +
    '<textarea id="' + t.id + '.note" data-key="' + t.id + '.note" placeholder="들린 차이, 이상했던 점 등"></textarea>';
  root.appendChild(el);
}

const REQUIRED = ["followX", "followY", "musicX", "musicY", "sideX", "sideY", "prefer"];
const complete = id => REQUIRED.every(k => state.answers[id + "." + k] !== undefined);
const progress = () => {
  let done = 0;
  for (const t of TASKS) {
    const ok = complete(t.id);
    if (ok) done++;
    const card = document.getElementById("card-" + t.id);
    card.classList.toggle("done", ok);
    card.querySelector(".state").textContent = ok ? "완료" : "미완료";
  }
  document.getElementById("progress").textContent = done + " / " + TASKS.length + " 과제 완료";
};

document.querySelectorAll("input[type=radio]").forEach(input => {
  if (state.answers[input.name] === input.value) input.checked = true;
  input.addEventListener("change", () => { state.answers[input.name] = input.value; save(); });
});
document.querySelectorAll("textarea[data-key]").forEach(area => {
  area.value = state.answers[area.dataset.key] || "";
  area.addEventListener("input", () => { state.answers[area.dataset.key] = area.value; save(); });
});
for (const id of ["who", "background"]) {
  const el = document.getElementById(id);
  el.value = state[id] || "";
  el.addEventListener("input", () => { state[id] = el.value; save(); });
}
// Only one player at a time
document.addEventListener("play", e => document.querySelectorAll("audio").forEach(a => { if (a !== e.target) a.pause(); }), true);

document.getElementById("save").addEventListener("click", () => {
  const missing = TASKS.filter(t => !complete(t.id)).map(t => t.index);
  const status = document.getElementById("progress");
  if (missing.length > 0) { status.textContent = "아직 답하지 않은 과제: " + missing.join(", ") + " (그래도 저장했습니다)"; }
  const data = { version: 1, who: state.who || "", background: state.background || "", savedAt: new Date().toISOString(), answers: state.answers };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  link.download = "blind-result-" + (state.who || "anonymous").replace(/[^\\w가-힣-]+/g, "_") + ".json";
  link.click();
});
document.getElementById("reset").addEventListener("click", () => {
  document.getElementById("reset").textContent = "한 번 더 누르면 지워집니다";
  document.getElementById("reset").onclick = () => { localStorage.removeItem(STORE); location.reload(); };
});
progress();
</script>
</body>
</html>
`
writeFileSync(join(KIT, "index.html"), html)
process.stderr.write(`kit: ${ready.length} tasks -> ${KIT}\n`)
