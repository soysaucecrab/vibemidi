# 배포 (M6)

2026-12-29에 확인했다. 형식은 공식 문서를 따랐다. 출처: code.claude.com/docs/en/plugins/*, claude.com/docs/connectors/building/mcpb.md, nodejs.org/api/typescript.html.

## 된 것

- **Claude Code 플러그인**
  - 저장소 자체가 플러그인이자 마켓플레이스다: `.claude-plugin/plugin.json`(MCP 서버 인라인 선언, `${CLAUDE_PLUGIN_ROOT}`)과 `.claude-plugin/marketplace.json`(`"source": "./"`).
  - 스킬은 루트의 `skills/vibemidi`다.
  - `claude plugin validate .`를 통과했다. 경고는 아이콘이 없다는 것뿐이다.
  - `claude --plugin-dir <저장소>`로 세션에 올리자 서버가 연결됐고 도구 12개가 모두 보였다.
- **플러그인 첫 실행**: 마켓플레이스 설치본은 `node_modules` 없는 저장소 사본이다. 그래서 MCP 서버를 `scripts/plugin-server.ts`로 띄운다. 이 스크립트는 의존성이 없으면 `npm install --omit=dev`를 한 번 돌리고 서버를 연다. 모든 출력은 stderr로 보낸다. `git archive`로 만든 새 사본에서 첫 실행 0.6초(캐시 설치), 두 번째 실행 0.13초에 도구 12개가 나왔다(`packages/mcp/test/plugin.test.ts`).
- **README**: 명세 6.8이 요구하는 내용을 적었다. 곡 정보가 모델 회사로 전송된다는 점, 포트가 공식 릴레이와 겹친다는 점, openDAW와 관계없는 프로젝트라는 점이다.

- **npm 패키지 빌드** (`npm run build` → `build/npm`, 2026-12-29)
  - 새 의존성 없이 TypeScript 컴파일러로 JS를 만든다. `rewriteRelativeImportExtensions`를 쓰고, `@vibemidi/*` import는 상대 경로로 바꾼다.
  - 런타임 의존성 세 개(`@modelcontextprotocol/sdk`, `ws`, `zod`)는 npm이 설치한다.
  - 컴파일된 서버를 타입 지우기 없이 실행해 도구 12개와 실제 openDAW 연결을 확인했다.
  - `npm pack --dry-run`: 48개 파일, 90KB.
  - 테스트: `packages/mcp/test/build.test.ts`.
  - 게시하면 `npx vibemidi`로 실행된다. 플러그인과 `.mcpb`도 이 패키지를 `npx`로 부르면 번들러가 필요 없다.

- **Claude Desktop 번들** (`npm run build:mcpb` → `build/vibemidi.mcpb`, 5.7MB, 2026-12-29)
  - 위 npm 빌드에 런타임 의존성을 npm 캐시에서만 설치한다(`--offline`, 내려받기 없음). 그 위에 `manifest.json`(manifest_version 0.3)을 얹고 `zip`으로 묶는다.
  - 저장소 밖에 풀고 `${__dirname}`을 바꿔 실행했다. 도구 12개가 매니페스트와 같았고, 실제 openDAW에 연결됐다.
  - 테스트: `packages/mcp/test/mcpb.test.ts`.
  - `mcpb pack` 도구는 쓰지 않았다. 내려받아야 하기 때문이다. 대신 형식은 MANIFEST.md를 따랐다.

## 게시 (2026-12-29)

- 저장소: https://github.com/soysaucecrab/vibemidi (공개, AGPL-3.0, 태그 `v0.1.0`)
  - 게시 전에 기록을 정리했다. 2차 평가 키트(POP909 음원과 정답표)가 한 커밋에 들어가 있어서, 그 커밋에서 빼고 다시 쌓았다. 공개 기록에는 음원, MIDI, 정답표가 없다.
- 플러그인: 저장소가 마켓플레이스다.
- Claude Desktop: Release v0.1.0의 `vibemidi.mcpb`.
- npm: 아직 올리지 않았다. 사용자가 `npm login` 뒤 `npm run build && cd build/npm && npm publish`를 한다.

## 남은 것 (사용자 결정이 필요)

1. **하나의 JS 파일로 묶기(번들). npm 게시를 하면 필요 없다.**
   - Node는 `node_modules` 안의 `.ts`를 실행하지 않는다.
   - 플러그인을 마켓플레이스로 설치하면 `npm install`이 돌지 않는다.
   - `.mcpb`도 의존성을 따로 설치하지 않는다.
   - 플러그인은 첫 실행 때 의존성을 설치하는 방식으로, `.mcpb`는 의존성을 번들 안에 넣는 방식으로 풀었다(위). **번들러는 필요 없다.**
2. **npm 게시.** 패키지 이름(명세 11.1의 이름 확인 포함), npm 계정, `npx`로 실행할 이름을 정해야 한다. 게시는 공개 작업이라 사용자가 직접 하거나 허락한다.
3. **Claude Desktop 번들(.mcpb)** — 만들었다(위). 공개 배포만 남았다.
   - `manifest.json`의 형식: `manifest_version`, `name`, `version`, `description`, `author`, `server.type: "node"`, `entry_point`, `mcp_config.args: ["${__dirname}/dist/vibemidi-mcp.mjs"]`.
   - 묶는 도구는 `@anthropic-ai/mcpb`(`mcpb pack`)다.
   - Claude Desktop에 Node가 함께 들어 있지만 버전은 문서에 없다. 그래서 타입 지우기에 기대지 않는 번들 JS가 필요하다(1번).
4. **아이콘**: 플러그인 목록용 정사각형 PNG(512~2048px).
