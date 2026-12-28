# 배포 (M6)

2026-12-29에 확인했다. 형식은 공식 문서를 따랐다. 출처: code.claude.com/docs/en/plugins/*, claude.com/docs/connectors/building/mcpb.md, nodejs.org/api/typescript.html.

## 된 것

- **Claude Code 플러그인**
  - 저장소 자체가 플러그인이자 마켓플레이스다: `.claude-plugin/plugin.json`(MCP 서버 인라인 선언, `${CLAUDE_PLUGIN_ROOT}`)과 `.claude-plugin/marketplace.json`(`"source": "./"`).
  - 스킬은 루트의 `skills/vibemidi`다.
  - `claude plugin validate .`를 통과했다. 경고는 아이콘이 없다는 것뿐이다.
  - `claude --plugin-dir <저장소>`로 세션에 올리자 서버가 연결됐고 도구 12개가 모두 보였다.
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

## 남은 것 (사용자 결정이 필요)

1. **하나의 JS 파일로 묶기(번들). npm 게시를 하면 필요 없다.**
   - Node는 `node_modules` 안의 `.ts`를 실행하지 않는다.
   - 플러그인을 마켓플레이스로 설치하면 `npm install`이 돌지 않는다.
   - `.mcpb`도 의존성을 따로 설치하지 않는다.
   - 그래서 `packages/mcp/src/main.ts`를 의존성까지 포함한 JS 파일 하나(`dist/vibemidi-mcp.mjs`)로 묶어야 한다. 묶기 전까지 플러그인은 `npm install`을 마친 저장소 폴더에서만 동작한다.
   - **제안:** 개발용 의존성으로 `esbuild`를 추가한다(약 10MB 내려받기).
2. **npm 게시.** 패키지 이름(명세 11.1의 이름 확인 포함), npm 계정, `npx`로 실행할 이름을 정해야 한다. 게시는 공개 작업이라 사용자가 직접 하거나 허락한다.
3. **Claude Desktop 번들(.mcpb)** — 만들었다(위). 공개 배포만 남았다.
   - `manifest.json`의 형식: `manifest_version`, `name`, `version`, `description`, `author`, `server.type: "node"`, `entry_point`, `mcp_config.args: ["${__dirname}/dist/vibemidi-mcp.mjs"]`.
   - 묶는 도구는 `@anthropic-ai/mcpb`(`mcpb pack`)다.
   - Claude Desktop에 Node가 함께 들어 있지만 버전은 문서에 없다. 그래서 타입 지우기에 기대지 않는 번들 JS가 필요하다(1번).
4. **아이콘**: 플러그인 목록용 정사각형 PNG(512~2048px).
