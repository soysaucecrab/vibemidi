# 바이브미디 (VibeMIDI)

브라우저 DAW [openDAW](https://opendaw.studio)와 Claude 같은 MCP 클라이언트 사이에 붙는 오픈소스 **MCP 서버와 스킬**이다. 말로 부탁하면 곡을 분석하고, 소리와 노트를 고치고, 곡을 새로 만들거나 빈 마디를 채운다.

*An MCP server and skill that lets an MCP client such as Claude understand, edit, compose and fill music in openDAW by talking about it.*

바이브미디는 openDAW와 관계없는 독립 프로젝트다.

**사용법은 [docs/USAGE.md](docs/USAGE.md)에 있다.**

## 할 수 있는 것

| 부탁 | 도구 |
|---|---|
| "이 곡 조가 뭐야?", "베이스가 뭐 치고 있어?" | `analyze`, `read_notes` |
| "5~8마디 먹먹하게", "멀리서 들리게" (처방 19개) | `shape_sound`, `compare` |
| "2절 베이스를 덜 바쁘게", "사람이 친 것처럼" | `transform_notes` |
| "바이올린이 기계 같아", "현악기답게 연주해줘" | `perform` |
| "화성 틀린 데 있어?" | `check` |
| "웅장한 오르간 곡 만들어줘" (코랄, 토카타와 푸가, 루프 등) | `compose_section` |
| "66마디 비어 있는데 채워줘" (후보 3개) | `fill_bars` |
| 무엇이든 되돌리기 | `revert` |

모든 수정에는 다음이 적용된다.
- openDAW 실행 취소 한 번으로 지워진다.
- 쓴 뒤에 다시 읽어 확인한다.
- 요청한 범위 밖은 바꾸지 않는다.
- 소리는 측정값으로만 말한다.

## 필요한 것

- Node.js 24 이상
- openDAW를 연 브라우저
- MCP 클라이언트: Claude Code 또는 Claude Desktop

## 설치

**Claude Code (플러그인, 권장):** 서버와 스킬이 함께 들어간다. 첫 실행 때 런타임 의존성을 한 번 설치한다(`npm install --omit=dev`).

```
claude plugin marketplace add soysaucecrab/vibemidi
claude plugin install vibemidi@vibemidi
```

**Claude Desktop (번들):** [Releases](https://github.com/soysaucecrab/vibemidi/releases)에서 `vibemidi.mcpb`를 받아, Claude Desktop에 끌어다 놓거나 더블클릭해 설치한다. 의존성까지 들어 있다. 스킬은 들어 있지 않고, 서버 안내문(사용자 언어로 답하기 등)만 들어 있다.

아래 방법들은 저장소를 받아서 쓴다.

```
git clone https://github.com/soysaucecrab/vibemidi.git vibemidi && cd vibemidi && npm install
```

한 번만 시험할 때는 `claude --plugin-dir <저장소 경로>`를 쓴다.

**Claude Code (직접 등록):**

```
claude mcp add vibemidi -- node --disable-warning=ExperimentalWarning <저장소>/packages/mcp/src/main.ts
```

스킬은 `skills/vibemidi`를 `~/.claude/skills/vibemidi`로 링크하거나 복사한다.

**Claude Desktop (직접 만든 번들):** `npm run build:mcpb`로 `build/vibemidi.mcpb`를 만든다.

**Claude Desktop (직접 등록):** `claude_desktop_config.json`의 `mcpServers`에 다음을 더한다.

```json
"vibemidi": { "command": "node", "args": ["--disable-warning=ExperimentalWarning", "<저장소>/packages/mcp/src/main.ts"] }
```

## openDAW 연결

openDAW에서 메뉴를 열고 **Connect Agent… > Local Relay > Connect**를 누른다. 바이브미디가 `ws://127.0.0.1:8790`에서 기다린다.

- 공식 openDAW 릴레이와 같은 포트라 **둘 중 하나만** 켤 수 있다.
- 바이브미디 서버가 여러 개 떠 있으면(Claude Desktop은 보통 둘을 띄운다), 첫 서버가 포트를 열고 나머지는 그 서버를 함께 쓴다.

## 개인정보와 안전

- 곡 정보(트랙 이름, 노트, 마커)는 **사용하는 MCP 클라이언트의 모델 회사로 전송된다.** 바이브미디는 모델을 부르지 않고 API 키를 받지 않는다.
- 바이브미디는 모델이 쓴 JavaScript를 openDAW에서 실행하지 않는다. openDAW에서 도는 스크립트는 정해진 템플릿으로만 만든다.
- WebSocket은 `127.0.0.1`에만 열고, 접속한 페이지의 `Origin`을 검사한다.
- 수정 기록은 `~/.vibemidi/edits/`에 남는다(본인만 읽기 가능, 최근 200개). 다른 바이브미디 프로세스에서도 되돌릴 수 있게 하기 위해서다.

## 개발

```
npm test            단위 테스트
npm run typecheck
npm run lint
npm run mcp         MCP 서버(stdio)
npm run build       npm 패키지 (build/npm)
npm run build:mcpb  Claude Desktop 번들 (build/vibemidi.mcpb)
npm run cli -- ...  클라이언트 없이 시험 (CLAUDE.md 참고)
```

- 명세: `docs/SPEC.md`
- openDAW 실측 기록: `docs/findings.md`
- 분석 평가: `docs/eval.md`
- 평가용 곡 자료(POP909-CL)는 저장소에 넣지 않는다. 받는 방법은 `scripts/fetch-pop909-cl.sh`에 있다.

## 라이선스

AGPL-3.0-or-later (`LICENSE`).
