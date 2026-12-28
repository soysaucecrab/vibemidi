# 바이브미디 (VibeMIDI)

openDAW 옆에 붙어, 말로 부탁하면 미디와 소리를 고치거나 만들어 주는 오픈소스 데스크톱 앱. 전체 명세는 `docs/SPEC.md`에 있다. 작업 전에 해당 단계(8장)와 openDAW 함정(3.3)을 읽는다.

사용자에게는 한국어로 답한다. 코드, 식별자, 주석, 커밋 메시지는 영어로 쓴다.

## 지금 단계

**M0 (사실 확인).** 단계가 끝나면 이 줄을 고친다. 완료 기준을 통과하기 전에 다음 단계 코드를 쓰지 않는다.

## 구조

```
packages/music-core    분석, 검사, 표현 사전. 순수 함수, 의존성 없음
packages/studio-link   openDAW WebSocket 규격, 스크립트 템플릿
packages/llm           모델 어댑터
packages/agent         도구, 지침, 대화 상태
packages/cli           화면 없이 시험
apps/desktop           Electron. Electron API는 여기서만 쓴다
reference/compose.py   성부 검사기와 구간별 작곡의 원형. 옮겨 쓸 참고용이며 고치지 않는다
```

의존 방향: `desktop, cli → agent → studio-link, llm, music-core`. 반대로 가져오지 않는다.

## 기술

TypeScript strict, ESM, npm workspaces, Vitest, Electron. 새 의존성은 이유를 말하고 추가한다.

- 빌드 없이 Node 24의 타입 지우기로 `.ts`를 바로 실행한다. 그래서 `erasableSyntaxOnly`를 켰다. `enum`, `namespace`, 생성자 매개변수 속성(`constructor(readonly x)`)을 쓰지 않는다. 상대 경로는 `.ts` 확장자까지 쓴다.
- 워크스페이스 패키지는 `exports`로 `src/*.ts`를 직접 가리킨다.
- TypeScript는 6.0.x로 고정했다. `typescript-eslint`가 6.1 미만만 지원한다.
- 의존성: `ws`(Node에 WebSocket 서버가 없음), 개발용 `typescript`, `vitest`, `eslint`, `typescript-eslint`, `@eslint/js`, `@types/node`, `@types/ws`.

처음 만들 때 아래 명령이 동작하게 구성하고, 바뀌면 이 목록을 고친다.

```
npm test              전체 단위 테스트
npm run typecheck
npm run lint
npm run cli -- <명령>  context: get_context 출력, probe: 읽기 전용 스크립트로 트랙 목록
npm run dev           데스크톱 앱 (M2부터)
```

## 반드시 지킬 것

1. **openDAW를 수정하거나 복제하지 않는다.** 규격이 궁금하면 https://github.com/andremichelle/openDAW 의 `AgentConnection.ts`, `scripts/mcp/relay.mjs`, `packages/studio/scripting/src/Api.ts`를 읽는다. 기억이나 추측으로 API 이름을 쓰지 않는다.
2. **LLM이 만든 JavaScript를 openDAW에서 실행하지 않는다.** LLM은 형식이 정해진 도구만 부르고, 스크립트는 `studio-link` 템플릿이 만든다. 값은 `JSON.stringify`로 넣는다.
3. **쓴 뒤에는 다시 읽어 확인한다.** openDAW는 적용에 실패해도 성공처럼 답할 수 있다.
4. **요청 범위 밖을 바꾸지 않는다.** 모든 수정에는 되돌리는 작업(`inverse`)이 있어야 한다.
5. **들은 척하지 않는다.** 소리에 대한 말은 측정값으로만 한다.
6. **키와 토큰을** 코드, 로그, 테스트 자료, 커밋에 넣지 않는다.
7. **WebSocket은 `127.0.0.1`에만 열고 `Origin`을 검사한다.**

## openDAW 요점

- 바이브미디가 서버다. openDAW가 `ws://127.0.0.1:8790`으로 접속해 온다.
- 시간은 PPQN. 4분음표 960, 4/4 한 마디 3840. 노트와 자동화 위치는 구간 시작 기준.
- `project.openInStudio()`를 불러야 적용된다.
- 호출 `id`는 숫자. 형식이 틀리면 openDAW는 답하지 않으므로 호출마다 제한 시간을 둔다.
- `begin_task`와 `end_task` 사이가 실행 취소 한 단계다. 마지막 호출 뒤 120초가 지나면 저절로 끝나므로, 계획을 마친 뒤 적용 직전에 시작한다.
- 열린 작업이 없을 때 다른 도구를 부르면 작업이 저절로 열린다. 열린 채로 `begin_task`를 부르면 제목만 바뀐다. 새 단계가 필요하면 `end_task`를 먼저 부른다.
- 취소 뒤에는 `run_script`만 막히고, 다음 `begin_task`가 풀어 준다.
- 자동화 값은 0~1. Revamp 주파수는 `ln(hz / 20) / ln(1000)`.
- 파라미터당 자동화 트랙은 하나. 먼저 `valueTrack()`으로 찾는다.

## 일하는 방식

- 기능은 테스트와 함께 만든다. 버그는 실패하는 테스트를 먼저 쓴다.
- 음악 규칙과 표현 사전은 코드에 흩뿌리지 말고 `music-core`의 데이터와 함수로 모은다.
- 실제 openDAW가 있어야 확인되는 것은 확인했다고 말하지 않는다. 사용자가 해볼 절차를 짧게 적어 준다.
- 실험으로 알게 된 openDAW 동작은 `docs/findings.md`에 날짜와 openDAW 버전을 함께 적는다.
- 명세와 실제가 다르면 실제를 따르고 `docs/SPEC.md`를 고친다.
- 커밋은 작게 나눈다. 푸시와 배포는 사용자가 요청할 때만 한다.

## 첫 작업

1. npm workspaces 뼈대와 `packages/studio-link`, `packages/cli`를 만든다.
2. `studio-link`에 WebSocket 서버를 구현하고, 가짜 openDAW로 테스트한다: 접속, 도구 목록, 호출과 응답, 끊김, 취소, 허용하지 않은 `Origin`.
3. `npm run cli -- context`로 실제 openDAW의 `get_context` 결과를 출력한다.
4. 사용자에게 연결 방법을 안내하고 M0 체크리스트를 함께 확인한다.
