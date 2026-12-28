# 바이브미디 (VibeMIDI)

openDAW와 Claude 사이에 붙어, 말로 부탁하면 미디와 소리를 고치거나 만들어 주는 오픈소스 **MCP 서버와 스킬**. 전체 명세는 `docs/SPEC.md`에 있다. 작업 전에 해당 단계(8장)와 openDAW 함정(3.3)을 읽는다.

사용자에게는 한국어로 답한다. 코드, 식별자, 주석, 커밋 메시지는 영어로 쓴다.

## 지금 단계

**M6 (배포).** M0, M1, M2는 2026-12-28에, M3, M4, M5는 2026-12-29에 끝났다(M5는 규칙 방식. AMT 선택 기능은 내려받기 허락 대기)(M3 블라인드 비교는 평가자 1명으로 사용자가 통과를 결정. 미룬 개선은 SPEC 8장 M3). 바이브미디는 이 컴퓨터의 Claude Code(사용자 범위)와 Claude Desktop에 등록돼 있다. 단계가 끝나면 이 줄을 고친다. 완료 기준을 통과하기 전에 다음 단계 코드를 쓰지 않는다.

## 구조

```
packages/music-core    분석, 검사, 표현 사전, 형식. 순수 함수, 의존성 없음
packages/studio-link   openDAW WebSocket 규격, 스크립트 템플릿, 가짜 openDAW
packages/tools         수정 도구의 구현 (Edit, 적용, 다시 읽기, 되돌리기). MCP를 모른다
packages/mcp           MCP 서버(stdio). MCP SDK는 여기서만 쓴다
packages/cli           클라이언트 없이 시험
skills/vibemidi        SKILL.md와 참고 문서. 판단 지침만, 음악 규칙과 사전은 넣지 않는다
reference/compose.py   성부 검사기와 구간별 작곡의 원형. 옮겨 쓸 참고용이며 고치지 않는다
```

의존 방향: `mcp, cli → tools → studio-link, music-core`. 반대로 가져오지 않는다.

LLM은 Claude 같은 MCP 클라이언트의 것이다. 바이브미디는 모델을 부르지 않고 키를 받지 않는다.

## 기술

TypeScript strict, ESM, npm workspaces, Vitest, MCP. 새 의존성은 이유를 말하고 추가한다.

- 빌드 없이 Node 24의 타입 지우기로 `.ts`를 바로 실행한다. 그래서 `erasableSyntaxOnly`를 켰다. `enum`, `namespace`, 생성자 매개변수 속성(`constructor(readonly x)`)을 쓰지 않는다. 상대 경로는 `.ts` 확장자까지 쓴다.
- 워크스페이스 패키지는 `exports`로 `src/*.ts`를 직접 가리킨다.
- TypeScript는 6.0.x로 고정했다. `typescript-eslint`가 6.1 미만만 지원한다.
- 의존성: `ws`(Node에 WebSocket 서버가 없음), 개발용 `typescript`, `vitest`, `eslint`, `typescript-eslint`, `@eslint/js`, `@types/node`, `@types/ws`.

처음 만들 때 아래 명령이 동작하게 구성하고, 바뀌면 이 목록을 고친다.

```
npm test              전체 단위 테스트
npm run typecheck
npm run lint
npm run cli -- <명령>  context, probe(읽기), muffle|shape --recipe <id> --track --from --to [--amount] [--no-measure],
                      recipe-check [--recipe <id>] --track --from --to (모든 처방 적용·측정·되돌리기, openDAW 업데이트 뒤 회귀 확인용),
                      demo(빈/데모 프로젝트에 Lead, Stereo Lead), revamp-bands --track, revamp-order, automation-test, drop-test(실험)
npm run mcp           MCP 서버를 stdio로 실행 (VIBEMIDI_PORT로 포트 변경)
npm run build         npm 패키지를 build/npm에 만든다 (tsc로 JS 컴파일, 작업공간 import를 상대 경로로. 번들러 없음)
npm run build:mcpb    Claude Desktop 번들 build/vibemidi.mcpb (위 빌드 + npm 캐시에서만 의존성 설치(--offline) + manifest.json, zip)
node --disable-warning=ExperimentalWarning eval/agent/run.ts  에이전트 평가 (openDAW 프로젝트를 비운다. eval/agent/README.md)
```

## 로컬에서 Claude에 붙이기

- MCP 서버: `claude mcp add vibemidi -- node --disable-warning=ExperimentalWarning <저장소>/packages/mcp/src/main.ts` (사용자 설정을 바꾸므로 사용자가 직접 하거나 허락을 받는다). 시험만 할 때는 `--mcp-config <파일> --strict-mcp-config`로 설정을 건드리지 않는다.
- 스킬: `skills/vibemidi`. 시험할 때는 작업 폴더의 `.claude/skills/vibemidi`로 링크한다.
- 공식 openDAW 릴레이와 같은 포트(8790)라 동시에 쓸 수 없다. 다른 바이브미디(예: Claude Desktop의 서버)가 포트를 쥐고 있으면, MCP 서버와 CLI는 그 연결을 함께 쓴다(공유 통로).

## 반드시 지킬 것

1. **openDAW를 수정하거나 복제하지 않는다.** 규격이 궁금하면 https://github.com/andremichelle/openDAW 의 `AgentConnection.ts`, `scripts/mcp/relay.mjs`, `packages/studio/scripting/src/Api.ts`를 읽는다. 기억이나 추측으로 API 이름을 쓰지 않는다.
2. **LLM이 만든 JavaScript를 openDAW에서 실행하지 않는다.** LLM은 형식이 정해진 도구만 부르고, 스크립트는 `studio-link` 템플릿이 만든다. 값은 `JSON.stringify`로 넣는다.
3. **쓴 뒤에는 다시 읽어 확인한다.** openDAW는 적용에 실패해도 성공처럼 답할 수 있다.
4. **요청 범위 밖을 바꾸지 않는다.** 모든 수정에는 되돌리는 작업(`inverse`)이 있어야 한다.
5. **들은 척하지 않는다.** 소리에 대한 말은 측정값으로만 한다.
6. **키와 토큰을** 코드, 로그, 테스트 자료, 커밋에 넣지 않는다.
7. **WebSocket은 `127.0.0.1`에만 열고 `Origin`을 검사한다.**
8. **MCP 서버의 stdout은 JSON-RPC 전용이다.** 로그와 안내는 stderr로 쓴다.
9. **openDAW의 `run_script`를 MCP 도구로 내보내지 않는다.** 트랙 이름 같은 사용자 문자열은 도구 결과에서 데이터로 표시한다.

## openDAW 요점

- 바이브미디가 서버다. openDAW가 `ws://127.0.0.1:8790`으로 접속해 온다. 공식 릴레이와 같은 포트라 동시에 켤 수 없다. 포트를 못 열어도 MCP 서버는 죽지 말고 이유를 알린다.
- 시간은 PPQN. 4분음표 960, 4/4 한 마디 3840. 노트와 자동화 위치는 구간 시작 기준.
- `project.openInStudio()`를 불러야 적용된다.
- 호출 `id`는 숫자. 형식이 틀리면 openDAW는 답하지 않으므로 호출마다 제한 시간을 둔다.
- `begin_task`와 `end_task` 사이가 실행 취소 한 단계다. 마지막 호출 뒤 120초가 지나면 저절로 끝난다. 수정 도구는 한 번 부를 때 시작, 적용, 다시 읽기, 끝내기를 모두 마친다.
- 열린 작업이 없을 때 다른 도구를 부르면 작업이 저절로 열린다. 열린 채로 `begin_task`를 부르면 제목만 바뀐다. 새 단계가 필요하면 `end_task`를 먼저 부른다.
- 취소 뒤에는 `run_script`만 막히고, 다음 `begin_task`가 풀어 준다.
- 자동화 값은 0~1. Revamp 주파수는 `ln(hz / 20) / ln(1000)`.
- Revamp 로우/하이패스 `order` k는 12×(k+1) dB/oct이고, 차단 주파수에서 −3×(k+1)dB다. `Api.ts` 주석(6~24dB)은 틀렸다(실측).
- 새 Revamp는 하이패스(40Hz)와 로우패스가 켜져 있고, 꺼진 셸프·벨에는 +6dB가 들어 있다. 장치를 만들 때는 `NEUTRAL_PROPS`를 먼저 깐다.
- 자동화 값 매핑(선형, 지수, 데시벨)은 `studio-link/parameters.ts`에 있다. 새 파라미터를 쓰려면 openDAW 어댑터(`*DeviceBoxAdapter.ts`)의 `ValueMapping`을 읽고 표에 더한다.
- 반복 구간이 꺼져 있어도 `loop.from`/`to`에는 값이 있다. `enabled`를 먼저 본다.
- 자동화가 있는 파라미터는 구간 밖에서 가장 가까운 구간 끝 값을 유지한다. 구간은 양 끝을 쉬는 값으로 끝낸다. 장치 `enabled`는 자동화할 수 없다.
- openDAW는 `run_script`를 동시에 실행하고, 그 사이 곡이 바뀌면 `openInStudio`를 조용히 버린다. `Studio`가 호출을 하나씩 보내고, 쓴 뒤에는 반드시 다시 읽는다.
- 실제 openDAW 확인은 Chrome으로 직접 한다: opendaw.studio > 새 프로젝트 > Connect Agent > Local Relay > Connect, 그다음 `npm run cli -- demo`.
- 파라미터당 자동화 트랙은 하나. 먼저 `valueTrack()`으로 찾는다.

## 일하는 방식

- 기능은 테스트와 함께 만든다. 버그는 실패하는 테스트를 먼저 쓴다.
- 음악 규칙과 표현 사전은 코드에 흩뿌리지 말고 `music-core`의 데이터와 함수로 모은다.
- 실제 openDAW가 있어야 확인되는 것은 확인했다고 말하지 않는다. 사용자가 해볼 절차를 짧게 적어 준다.
- 실험으로 알게 된 openDAW 동작은 `docs/findings.md`에 날짜와 openDAW 버전을 함께 적는다.
- 명세와 실제가 다르면 실제를 따르고 `docs/SPEC.md`를 고친다.
- 커밋은 작게 나눈다. 푸시와 배포는 사용자가 요청할 때만 한다.

## 첫 작업

1. ~~npm workspaces 뼈대와 `packages/studio-link`, `packages/cli`를 만든다.~~ (완료)
2. ~~`studio-link`에 WebSocket 서버를 구현하고, 가짜 openDAW로 테스트한다.~~ (완료)
3. ~~`npm run cli -- context`, `probe`를 만든다.~~ (완료. 실제 openDAW로는 아직 확인하지 않음)
4. ~~사용자와 실제 openDAW로 M0 체크리스트를 확인하고 `docs/findings.md`에 적는다.~~ (완료)
