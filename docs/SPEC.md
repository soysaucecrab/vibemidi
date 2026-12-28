# 바이브미디 (VibeMIDI) 명세서

버전 0.2 · 2026-12-28 · openDAW 커밋 `a5a682c`(2026-12-25) 코드를 읽고 작성. 3장은 같은 커밋의 원본과 대조해 고쳤다. **[확인 필요]** 표시는 코드만 읽었거나 추정한 내용이라 실행해서 검증해야 한다.

## 1. 한 줄 정의

openDAW 옆에 붙어서 곡을 이해하고, 말로 부탁하면 미디와 소리를 직접 고치거나 처음부터 만들어 주는 오픈소스 데스크톱 프로그램.

### 핵심 사용 장면

1. **구간 수정.** 구간을 고르고 "여기 먹먹하게 해줘"라고 하면 그 구간에만 필터 곡선이 그려진다. 다른 구간과 노트는 그대로다.
2. **질문하고 작곡.** "웅장한 오르간 곡 만들어줘"라고 하면 용도와 형식을 묻고, 설계도를 보여준 뒤, 구간별로 써서 openDAW에 넣는다.
3. **말로 다듬기.** "종이 더 뎅~~ 하고 울렸으면", "타닥타닥하는 소리 없애줘" 같은 표현을 알아듣고 고친다.

### 하지 않는 것

- DAW를 새로 만들지 않는다. 편집, 악기, 믹서, 재생은 openDAW가 맡는다.
- 프롬프트 하나로 완성 음원을 뽑는 서비스가 아니다. 결과물은 언제나 편집 가능한 노트, 악기, 자동화다.
- openDAW 코드를 고치지 않는다. 필요한 변경은 업스트림에 제안한다.
- 유료 기능, 광고, 계정, 자체 서버를 두지 않는다.

## 2. 정해진 결정

| 항목 | 결정 | 이유 |
|---|---|---|
| 형태 | 데스크톱 앱, **Electron** | 아래 2.1 |
| DAW | openDAW를 수정 없이 사용 | 에이전트 연결 기능이 이미 있음 |
| 화면 | 왼쪽 openDAW, 오른쪽 바이브미디 패널 | 곡을 보면서 말로 고치기 위해 |
| 언어 | TypeScript, Node.js | 셸, 에이전트, 음악 엔진을 한 언어로 |
| LLM | 교체 가능. 사용자가 자기 키나 로컬 모델 사용 | 무료 프로젝트라 서버비를 낼 수 없음 |
| 라이선스 | AGPL-3.0-or-later | 나중에 openDAW 빌드를 앱에 포함할 여지를 남김 |

### 2.1 왜 Electron인가

| | Electron | Tauri | C++ (JUCE) |
|---|---|---|---|
| openDAW 실행 | Chromium 내장이라 브라우저와 동일 | macOS와 Linux는 WebKit이라 기능 차이 있음 | 불가. DAW를 바꾸거나 새로 만들어야 함 |
| 언어 | TypeScript | TypeScript + Rust | C++ |
| 설치 크기 | 큼 | 작음 | 작음 |

openDAW의 자체 데스크톱 계획(`plans/tauri.md`)은 Tauri를 검토하면서, WebKit에서 Web MIDI와 출력 장치 선택이 안 되는 점과 시작에 필요한 `crossOriginIsolated` 조건을 위험으로 적어 두었다. Electron은 이 문제를 피한다. 크기를 희생하고 첫 버전을 빨리 안정시킨다.

핵심 로직은 Electron에 의존하지 않게 만든다(4장). openDAW 공식 데스크톱 앱이 나오면 셸만 버리고 연결할 수 있어야 한다.

### 2.2 openDAW를 불러오는 방식

- **v1: `https://opendaw.studio`를 그대로 띄운다.** 샘플 서버가 동작하고, 업데이트가 자동이며, openDAW 코드를 재배포하지 않는다. 대신 인터넷이 필요하다.
- **이후: 고정 버전을 앱에 포함해 오프라인 지원.** 주의: openDAW의 프로젝트는 브라우저 저장소(OPFS)에 주소(origin)별로 저장된다. 주소가 바뀌면 기존 프로젝트가 보이지 않으므로, 전환할 때 내보내기와 가져오기를 반드시 제공한다.
- 공식 제품처럼 보이지 않게 한다. 앱과 README에 "openDAW와 제휴하지 않은 독립 프로젝트"라고 적는다. 공개 배포 전에 openDAW 개발자에게 알린다.

## 3. 확인된 openDAW 연결 규격

근거 파일: `scripts/mcp/relay.mjs`, `packages/app/studio/src/script/AgentConnection.ts`, `AgentTexts.ts`, `AgentTask.ts`, `AgentConnectDialog.tsx`, `packages/studio/scripting/src/Api.ts`

### 3.1 연결

- 사용자가 openDAW 메뉴 > Connect Agent... > Local Relay > Connect를 누르면, **openDAW가 `ws://127.0.0.1:8790`으로 접속해 온다.** 바이브미디가 WebSocket 서버다. 공식 릴레이를 쓰지 않고 이 규격을 직접 구현한다.
- 대화상자의 기본값은 Local Relay가 아니라 **Server**(`wss://live.opendaw.studio`)다. 고른 방식은 브라우저 `localStorage`(`agent-relay-mode`)에 남지만, Connect는 매번 눌러야 한다. 안내할 때 Local Relay를 고르라고 분명히 적는다.
- 접속 직후 openDAW가 보낸다: `{type:"agent", instructions, tools}`
- 바이브미디가 호출한다: `{id, kind:"tool", name, arguments}`. **`id`는 숫자여야 한다.** 형식이 틀린 메시지는 openDAW가 답 없이 버리므로, 호출마다 제한 시간을 둔다.
- openDAW가 답한다: `{type:"tool-result", id, text, isError}`. 모르는 도구 이름에는 `isError: true`로 `Unknown tool <name>`을 돌려준다.
- 끊기면 openDAW가 2초마다 다시 접속한다. 끊길 때 열린 작업은 끝나고, 답을 기다리던 호출에는 답이 오지 않는다. 기다리던 호출은 바이브미디가 직접 실패 처리한다.
- openDAW는 연결을 하나만 연다. 바이브미디도 두 번째 접속은 닫는다(공식 릴레이는 코드 1013으로 닫는다).
- 코드상 연결은 이 대화상자에서만 시작된다. 앱을 켤 때마다 Connect를 눌러야 하므로 첫 화면에서 안내하고, 자동 연결 옵션을 업스트림에 제안한다.

### 3.2 openDAW가 제공하는 도구

| 도구 | 역할 |
|---|---|
| `get_api {part}` | 스크립트 API 문서를 나눠서 반환. `part`는 1부터 세는 정수이고, 1부에 규칙이 먼저 온다. 범위 밖이면 `There are N parts.` 오류 |
| `get_context {}` | 프로젝트 이름, 편집 중인 장치(`editingDevice`)와 구간(`editingRegion`), 선택 항목(`selection`), 재생 위치(`playhead`), 반복 구간(`loop: {enabled, from, to}`). 대상은 `{type, uuid}`로 오고 `project.findByUuid(uuid)`로 찾는다. 열린 프로젝트가 없으면 `project: null` |
| `run_script {code}` | JavaScript 실행. 최상위 `await`와 `return` 가능. 반환값(JSON), 반환이 없으면 `"ok"`, 실패하면 오류 메시지 |
| `begin_task {title}` / `end_task {}` | 사이의 변경을 실행 취소 한 단계로 묶음 |

도구 목록 순서는 `get_api, run_script, begin_task, end_task, get_context`다.

### 3.3 함정 (구현 전에 꼭 읽을 것)

1. **시간 단위는 PPQN이다.** 4분음표 = 960, 4/4 한 마디 = 3840. 노트와 자동화 위치는 곡이 아니라 **구간(region) 시작 기준**이다.
2. **변경은 `project.openInStudio()`를 불러야 적용된다.**
3. **적용 실패가 조용히 지나갈 수 있다.** 스크립트가 도는 동안 사용자가 곡을 바꾸면 openDAW는 화면에 알림만 띄우고 적용하지 않는다. 스크립트 결과는 성공처럼 보일 수 있다. **쓴 뒤에는 새 스크립트로 다시 읽어 확인한다.**
4. **작업은 마지막 호출 뒤 120초가 지나면 자동으로 끝난다.** LLM이 오래 생각하면 실행 취소가 여러 단계로 쪼개진다. 계획과 스크립트를 먼저 준비하고, `begin_task`는 적용 직전에 부른다.
5. **작업은 저절로 열린다.** 열린 작업이 없을 때 `begin_task`, `end_task` 말고 다른 도구를 부르면 openDAW가 작업을 연다. `get_context`와 `get_api`는 "The agent is reading the project.", `run_script`는 "The agent is changing the project."라는 제목이고, 화면에 작업 대화상자가 뜬다. 작업이 열린 채로 `begin_task`를 부르면 **제목만 바뀌고 새 실행 취소 단계가 생기지 않는다.** 읽기와 쓰기를 다른 단계로 나누려면 `end_task`를 먼저 부른다. 읽기만 했으면 끝에 `end_task`를 불러 대화상자를 닫는다.
6. **사용자가 취소하면** 작업이 끝나고, 이후 `run_script`가 `The user cancelled. Stop and report what you did so far.` 오류로 돌아온다. `get_context`와 `get_api`는 계속 답한다. 다음 `begin_task`가 취소 상태를 푼다. 취소를 받으면 즉시 멈추고 한 일만 보고한다. 취소 전에 한 변경은 남고 실행 취소로 되돌릴 수 있다.
7. **파라미터 하나에 자동화 트랙은 하나다.** 이미 있으면 `addValueTrack`이 오류를 낸다. `unit.valueTrack(target, path)`로 먼저 찾는다. 같은 트랙의 구간은 겹칠 수 없다.
8. **자동화 값은 0~1로 정규화된다.** Revamp 이퀄라이저의 주파수는 20~20,000Hz 지수 매핑이다: `value = ln(hz / 20) / ln(1000)`. 예: 700Hz ≈ 0.515, 20,000Hz = 1.
9. **Revamp 필터 `order`의 뜻이 문서와 화면 코드에서 다르다.** `Api.ts`의 `RevampPass`는 `order` 0~3을 6, 12, 18, 24dB/oct라고 적었다(그러면 `order: 2`는 18dB). 초판은 화면 코드가 12~48dB라고 적었으나 이번에는 대조하지 않았다. 측정으로 확인한다. **[확인 필요]**
10. **`get_context`에는 시간 범위 선택이 없다.** 선택한 구간과 노트, 반복 구간만 있다. 범위를 정하는 규칙은 6.2를 따른다.
11. **API에 실행 취소가 없다.** 되돌리기는 6.4 방식으로 직접 구현한다.
12. openDAW가 보내는 기본 `instructions`에는 "요청 없이는 작곡하지 말라"는 규칙이 있다. 바이브미디는 자체 지침을 쓰되, **사용자가 말하지 않은 음악적 추가를 하지 않는다**는 정신은 지킨다.

## 4. 구조

```
Electron 앱
├─ 메인 프로세스: 창, 키 보관, 프로세스 관리
├─ 왼쪽 화면: https://opendaw.studio (격리, 권한 최소)
├─ 오른쪽 화면: 바이브미디 패널 (대화, 설계도, 수정 전후)
└─ 에이전트 프로세스 (Electron utilityProcess)
     ├─ studio-link   openDAW와 WebSocket 통신
     ├─ agent         대화, 도구 호출, 질문 흐름
     ├─ music-core    분석, 검사, 표현 사전 (순수 함수)
     └─ llm           모델 어댑터
```

### 폴더

```
vibemidi/
├─ CLAUDE.md
├─ docs/SPEC.md
├─ reference/compose.py      오르간 곡 작곡 스크립트 (성부 검사기 원형)
├─ packages/
│  ├─ music-core/            의존성 없음. openDAW도 LLM도 모른다
│  ├─ studio-link/           연결 규격, 스크립트 템플릿, 쓰고 확인하기
│  ├─ llm/                   모델 어댑터
│  ├─ agent/                 도구, 지침, 대화 상태
│  └─ cli/                   화면 없이 시험하는 명령줄 도구
└─ apps/desktop/             Electron
```

의존 방향: `desktop, cli → agent → studio-link, llm, music-core`. 거꾸로 가면 안 된다. Electron API는 `apps/desktop` 밖에서 쓰지 않는다.

## 5. 핵심 데이터

```ts
type Note = { id: string; start: number; dur: number; pitch: number; vel: number } // 곡 기준 PPQN (openDAW의 구간 기준 위치는 studio-link가 변환), vel 0..1
type TrackRole = "melody" | "chords" | "bass" | "drums" | "pad" | "counter" | "fx"
type Track = { id: string; name: string; instrument: string; role?: TrackRole; notes: Note[] }
type Range = { from: number; to: number; trackIds: string[] | "all" }
type Score = { bpm: number; meter: [number, number]; key?: { root: number; mode: string }; length: number; tracks: Track[] }

type Edit = {
  title: string                 // 실행 취소 목록에 보일 이름
  kind: "sound" | "performance" | "notes" | "structure"
  range: Range
  ops: Op[]                     // 형식이 정해진 작업 목록
  inverse: Op[]                 // 되돌리는 작업
}
```

`studio-link`가 openDAW 프로젝트를 `Score`로 읽고 `Op`를 스크립트로 바꾼다. 반복되는 구간(`loopDuration < duration`)과 연결 복사본은 펼쳐서 읽되, 고칠 때 다른 위치까지 같이 바뀌면 먼저 사용자에게 알린다.

## 6. 기능 명세

### 6.1 에이전트 도구

**LLM은 JavaScript를 직접 쓰지 않는다.** 아래 도구만 부르고, 스크립트는 검증된 템플릿에서 만든다. 잘못된 코드와 파괴적인 변경을 막고 테스트할 수 있게 하기 위해서다.

| 도구 | 하는 일 |
|---|---|
| `get_song` | 곡 요약: 빠르기, 조, 길이, 트랙, 장치 |
| `get_focus` | 사용자가 지금 보고 있는 범위와 트랙 |
| `analyze {range}` | 코드 진행, 조, 구간, 트랙 역할, 리듬 밀도, 음역 |
| `read_notes {track, range}` | 노트 목록 |
| `write_notes {track, range, mode, notes}` | 노트 쓰기 (바꾸기 또는 더하기) |
| `transform_notes {track, range, op, amount}` | 옮기기, 세기, 길이, 박자 맞추기, 솎기 |
| `shape_sound {range, recipe, amount}` | 표현 사전의 처방을 구간에 적용 |
| `set_automation {track, param, points}` | 자동화 곡선 |
| `set_mixer {track, volume?, pan?, mute?}` | 믹서 |
| `add_track {name, instrument}` | 트랙 추가 |
| `check {range}` | 6.6 검사 실행 |
| `ask {questions}` | 패널에 질문 카드 표시 |
| `propose_plan {plan}` | 설계도 표시, 승인 대기 |
| `revert {editId}` | 바이브미디가 한 수정 되돌리기 |

트랙이나 장치 삭제는 사용자가 분명히 요청했을 때만 한다.

### 6.2 "여기"가 어디인지 정하기

우선순위: ① 메시지에 적힌 위치("33마디부터", "1분 9초부터") → ② 선택한 구간이나 노트 → ③ 켜져 있는 반복 구간 → ④ 편집 중인 구간 → ⑤ 없으면 묻는다.

정한 범위는 입력창 위에 항상 보여준다. 예: `보는 중: 오르간 45~60마디`

### 6.3 표현 사전

요청을 먼저 네 종류로 나눈다: **소리 / 연주 / 음 / 구조.** 소리 요청에 노트를 바꾸거나, 음 요청에 이펙트로 때우지 않는다.

| 표현 | 종류 | 처방 |
|---|---|---|
| 먹먹하게, 물속처럼 | 소리 | 로우패스 700Hz 안팎, 앞뒤로 짧게 이어지게 |
| 멀리서 | 소리 | 고음 줄이기, 직접음 줄이고 리버브 늘리기 |
| 웅장하게, 울리게 | 소리 | 리버브 길이와 양 늘리기, 저음 보강 |
| 또렷하게 | 소리 | 직접음 늘리기, 중고음 보강. 잔향 길이는 유지 |
| 뎅~ 하고 크게 | 소리 | 음량, 울림 길이, 한 옥타브 아래 겹치기, 다른 악기 잠깐 줄이기 |
| 타닥거려, 지직거려 | 소리(문제) | 원인 찾기: 어택 잡음, 끊긴 파형, 클리핑. 최근 수정부터 의심 |
| 사람이 친 것처럼 | 연주 | 타이밍과 세기에 작은 흔들림 |
| 덜 바쁘게 | 음 | 약박부터 솎기. 화음 뼈대와 첫 박은 유지 |
| 긴장감 있게 | 음 | 지속 저음, 7음과 감화음, 해결 미루기 |

- 사전은 코드가 아니라 `music-core/vocab/*.json` 데이터로 둔다. 기여하기 쉽게 하기 위해서다. 항목: 표현, 종류, 처방, 기본 세기, 허용 범위.
- "조금", "더", "완전"은 세기로 바꾼다(0.3 / +0.25 / 1.0).
- 뜻이 갈리는 말("어둡게")은 길게 묻지 말고 두 가지를 만들어 고르게 한다.

### 6.4 수정, 비교, 되돌리기

1. 범위와 종류를 정하고 `Edit`를 만든다.
2. 노트 수정이면 `check`를 통과할 때까지 고친다(최대 3회).
3. `begin_task` → 적용 → 다시 읽어 확인 → `end_task`
4. 패널에 무엇을 어디에 했는지 1~3문장과 `수정 전 듣기`, `수정 후 듣기`, `유지`, `되돌리기`를 보여준다.

- **소리 비교:** 추가한 자동화와 이펙트를 켜고 끈다.
- **노트 비교:** 원본 노트를 앱에 보관했다가 `Op`로 바꿔 넣는다.
- **되돌리기:** `inverse`를 실행한다. 그 사이 사용자가 같은 부분을 고쳤으면 덮어쓰지 말고 알린다.
- **소리 자동 비교:** `project.mixdown()`은 아직 적용하지 않은 변경까지 포함해 렌더링한다. 적용 전후를 스크립트 안에서 렌더링하고 **측정값만** 반환한다: 구간 음량, 최대값, 대역별 세기, 순간적으로 튀는 고음(3ms 단위). 의도하지 않은 변화가 크면 적용하지 않는다.

에이전트는 소리를 들을 수 없다. 측정한 것만 말하고 "좋게 들린다"고 말하지 않는다.

### 6.5 질문하고 작곡하기

1. **질문.** 한 번에 3~5개, 선택지 형태, 모든 질문에 "알아서 해줘". 첫 질문은 언제나 **용도**다(게임, 영상, 감상, 연습). 용도가 길이, 반복 여부, 난이도를 정한다. 이미 말한 것은 묻지 않는다.
2. **설계도.** 구간, 마디 수, 조, 빠르기, 구간별 역할. 에이전트가 스스로 정한 것은 따로 표시한다. 승인하거나 고칠 수 있다.
3. **작곡.** 구간별로 쓰고 매번 검사한다. 구간이 끝날 때마다 openDAW에 넣어 바로 들을 수 있게 한다.
4. **마무리.** 마커로 구간 이름을 남긴다. 게임용이면 반복 시작과 끝을 표시하고 이음새를 확인한다.

형식별 지식은 `music-core/forms/`에 둔다. 첫 버전: 토카타와 푸가, 코랄, 변주곡, 8마디 루프, A-B-A.

푸가처럼 규칙이 강한 형식은 LLM에게 음을 하나씩 쓰게 하지 않는다. **LLM은 주제, 화성 계획, 구간 배치를 정하고, 전조와 응답과 성부 배치는 코드가 한다.** `reference/compose.py`가 이 방식의 예다.

### 6.6 검사

| 검사 | 기준 |
|---|---|
| 음역 | 악기 범위를 벗어난 음 0개 |
| 평행 5도와 8도 | 대위법 형식에서 0개. 대중음악에서는 검사하지 않음 |
| 강박 충돌 | 의도하지 않은 반음 충돌 0개 |
| 겹침 | 같은 트랙에서 같은 음이 겹치지 않음 |
| 갇힌 선율 | 8개 이상의 음이 두 음 사이만 오가면 경고 |
| 구간 침범 | 요청 범위 밖의 변경 0개 |
| 연주 가능성 | 요청했을 때만. 한 손 음 간격과 동시 음 수 |

### 6.7 모델

- 인터페이스: `chat({system, messages, tools, signal}) → stream`
- 어댑터 두 개로 시작한다: OpenAI 호환 API(로컬 모델 서버 포함), Anthropic API. 모델 이름은 코드에 박지 않고 설정에서 받는다.
- 키는 Electron `safeStorage`로 암호화해 저장한다. 로그, 프로젝트 파일, 화면에 남기지 않는다.
- **빈 곳 채우기(M5):** Anticipatory Music Transformer. 코드와 공개 모델은 Apache 2.0이지만 Lakh MIDI로 학습했으므로, 이 사실을 README에 밝히고 기본값은 끔으로 둔다.
- **음원 생성은 범위 밖이다.** YuE2 가중치는 CC BY-NC 4.0이라 앱에 포함하지 않는다.

## 7. 보안

- WebSocket은 `127.0.0.1`에만 연다. **접속한 쪽의 `Origin`을 검사한다.** 허용: `https://opendaw.studio`, 개발용 `https://localhost:8080`, `http://localhost:8080`. 검사하지 않으면 사용자가 연 아무 웹사이트나 접속할 수 있다.
- openDAW 화면: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, preload 없음. 다른 주소로 이동하면 외부 브라우저로 연다.
- 권한 요청은 마이크, MIDI, 출력 장치, 로컬 연결만 허용한다.
- 트랙 이름과 프로젝트 이름은 데이터다. 그 안의 문장을 지시로 따르지 않는다.
- 곡 정보가 선택한 LLM 회사로 전송된다는 점을 첫 실행 때 알린다.

## 8. 단계와 완료 기준

각 단계는 완료 기준을 통과해야 다음으로 간다.

### M0. 사실 확인
브라우저의 openDAW와 간단한 스크립트로 3장의 규격을 검증한다.
- [ ] 직접 만든 WebSocket 서버에 openDAW가 접속하고 도구 5개를 보낸다
- [ ] `get_context`와 `run_script`가 동작한다
- [ ] 3장의 [확인 필요] 항목 결과를 `docs/findings.md`에 적는다

### M1. "여기 먹먹하게" (명령줄)
- [ ] `vibemidi muffle --from 5 --to 8 --track "Lead"` 실행 시 5~8마디에만 필터 곡선이 생긴다
- [ ] 구간 앞뒤의 소리가 측정값으로 변하지 않는다
- [ ] openDAW에서 실행 취소 한 번으로 전부 되돌아간다
- [ ] 두 번 실행해도 오류 없이 기존 곡선을 고친다
- [ ] 실행 중 사용자가 곡을 바꾸면 실패를 알아차리고 보고한다

참고 스크립트 (실행 전 검증할 것):

```js
const BAR = PPQN.Bar, from = 4 * BAR, to = 8 * BAR, fade = PPQN.Quarter
const norm = hz => Math.log(hz / 20) / Math.log(1000)
const project = await openDAW.getProject()
const unit = project.findAudioUnit("Lead")
if (unit === null) { return { error: "track not found" } }
const eq = unit.addAudioEffect("Revamp", { label: "VibeMIDI Muffle", lowPass: { enabled: true, frequency: 20000, order: 2 } })
const lane = unit.addValueTrack(eq, "lowPass.frequency")
lane.addRegion({ position: from - fade, duration: to - from + 2 * fade, label: "먹먹하게" }).addEvents([
    { position: 0, value: 1 },
    { position: fade, value: norm(700) },
    { position: fade + (to - from), value: norm(700) },
    { position: 2 * fade + (to - from), value: 1 }
])
project.openInStudio()
return { eq: eq.uuid, lane: lane.uuid }
```

확인할 점: 구간 밖에서 자동화 값이 어떻게 유지되는지, 20,000Hz로 열린 필터가 정말 소리에 영향이 없는지, 곡 첫머리에서 `from - fade`가 음수가 되는 경우.

이 스크립트가 쓰는 이름(`findAudioUnit`, `addAudioEffect`, `addValueTrack`, `valueTrack`, `openInStudio`)은 `Api.ts`에 있다. 다만 이대로는 두 번째 실행 때 `addAudioEffect`가 Revamp를 하나 더 만든다. 실제 템플릿은 라벨로 기존 장치를 찾고 `unit.valueTrack(eq, "lowPass.frequency")`로 기존 트랙을 찾은 뒤에 만든다.

### M2. 데스크톱 앱과 대화
- [ ] 왼쪽 openDAW, 오른쪽 패널이 한 창에 뜬다
- [ ] 앱을 껐다 켜도 openDAW 프로젝트가 남아 있다
- [ ] 키를 넣고 "여기 먹먹하게 해줘"라고 하면 M1과 같은 결과가 나온다
- [ ] 수정 전후 듣기, 유지, 되돌리기가 동작한다
- [ ] 표현 사전 10개가 테스트를 통과한다

### M3. 곡 이해와 노트 수정
- [ ] 정답을 아는 미디 20곡에서 조 90%, 마디별 코드 80% 이상 맞힌다
- [ ] "2절 베이스를 덜 바쁘게"가 해당 구간의 베이스만 바꾼다
- [ ] 음악 하는 사람 3명 이상이 블라인드로 비교해, 범용 LLM에게 미디를 그대로 준 결과보다 낫다고 평가한다

### M4. 질문하고 작곡하기
- [ ] "웅장한 오르간 곡"이 질문, 설계도, 작곡, 삽입까지 이어진다
- [ ] 6.6 검사를 모두 통과한다
- [ ] 결과가 악기와 자동화가 있는 편집 가능한 프로젝트다

### M5. 빈 곳 채우기
- [ ] 선택한 마디를 앞뒤에 맞게 채우고 후보 3개를 들려준다

### M6. 배포
- [ ] Windows와 macOS 설치 파일을 GitHub Actions로 만든다. 서명 없는 앱의 경고와 여는 방법을 안내한다

**M3의 블라인드 비교가 이 프로젝트의 갈림길이다.** 범용 LLM보다 낫지 않으면 기능을 늘리지 말고 분석과 도구를 고친다.

## 9. 테스트

- `music-core`: 순수 함수 단위 테스트. 네트워크도 openDAW도 필요 없다.
- `studio-link`: 가짜 openDAW 서버로 규격 테스트. 끊김, 취소, 조용한 적용 실패를 포함한다.
- 실제 openDAW 테스트는 따로 두고 손으로 돌린다. openDAW가 업데이트되면 먼저 실행한다.
- 에이전트: 요청과 기대 결과 묶음(`eval/*.json`). 문장이 아니라 **결과 곡**을 비교한다.

처음부터 넣을 회귀 테스트 (실제로 겪은 문제):
1. 폭주하던 음계가 음역 끝에 걸려 두 음만 반복했다 → 갇힌 선율 검사
2. 푸가 성부가 옥타브로 나란히 움직인 곳이 61군데였다 → 평행 검사
3. 또렷하게 하려고 넣은 어택 잡음이 "타닥타닥"으로 들렸다 → 수정 전후 튀는 고음 비교
4. 종을 키우자 오르간이 묻혔다 → 악기 사이 음량 차이 측정

## 10. 위험

| 위험 | 대응 |
|---|---|
| openDAW 규격이 예고 없이 바뀜 | 접속 때 도구 목록을 확인하고, 다르면 기능을 멈추고 안내 |
| openDAW의 방향과 충돌 (본체에 생성형 음악 기능을 넣지 않는다는 공식 입장) | 독립 프로젝트로 유지. 사용자 주도 원칙을 지킴 |
| LLM의 음악 이해 부족 | 분석과 검사를 코드로 처리하고 LLM에는 판단만 맡김 |
| 모델 비용 부담 | 로컬 모델 지원, 노트 전체 대신 요약과 필요한 범위만 전송 |
| 학습 데이터 저작권 | 자체 모델을 포함하지 않음. 선택 기능은 출처를 밝힘 |

## 11. 아직 정하지 않은 것

1. 이름과 상표: "바이브미디 / VibeMIDI"를 이미 쓰는 곳이 있는지 확인
2. 먼저 지원할 운영체제
3. 패널 화면의 기본 언어 (제안: 한국어와 영어)
