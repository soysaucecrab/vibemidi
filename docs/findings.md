# openDAW 실험 기록

실제 openDAW에서 돌려 보고 알게 된 동작만 적는다. 항목마다 날짜, openDAW 버전(커밋이나 화면의 버전), 절차, 결과를 남긴다. 코드를 읽고 알게 된 것은 `SPEC.md` 3장에 적는다.

## 아직 확인할 것 (M0)

- [x] 직접 만든 WebSocket 서버에 openDAW가 접속하고 도구 5개를 보낸다 (2026-12-28)
- [x] `get_context`와 `run_script`가 동작한다 (2026-12-28)
- [x] 접속할 때 `Origin` 헤더 값 (2026-12-28, `https://opendaw.studio`)
- [x] Revamp `order` 0~3의 실제 기울기 (2026-12-28, 12×(order+1) dB/oct)
- [ ] `get_context`만 불렀을 때 작업 대화상자가 뜨는지, `end_task`로 닫히는지 (SPEC 3.3-5). 2026-12-28에는 보지 못함. 너무 빨라서 놓쳤을 수 있다
- [x] 아무것도 바꾸지 않은 작업(`probe`)이 실행 취소 목록에 빈 단계를 남기는지 (2026-12-28, 남기지 않음. M1 실측 참고)
- [ ] `run_script` 결과 형식: 반환이 없으면 정확히 `ok`인지 (객체 반환은 JSON으로 오는 것을 확인)
- [x] https 페이지에서 `ws://127.0.0.1`로 접속할 때 브라우저가 권한(로컬 네트워크 접근)을 묻는지 (2026-12-28, 묻지 않음. 브라우저 미기록)

## 기록

### 2026-12-28 · opendaw.studio (버전 미기록) · 첫 연결

절차: `npm run cli -- context`를 실행하고 openDAW 메뉴 > Connect Agent... > Local Relay > Connect를 누른다. 이어서 `npm run cli -- probe`를 실행한다. 새 프로젝트 "Untitled"에 Output 유닛만 있는 상태였다.

결과:
- openDAW가 `Origin: https://opendaw.studio`로 접속했다. 도구는 `get_api, run_script, begin_task, end_task, get_context` 순서로 5개였고, SPEC 3.2와 같다.
- `get_context`: `{"project":"Untitled","editingDevice":null,"editingRegion":null,"selection":[],"playhead":0,"loop":{"enabled":false,"from":0,"to":15360}}`. 반복 구간이 꺼져 있어도 `from`과 `to`에는 값(0~4마디)이 들어 있다. **`loop.enabled`를 보지 않고 범위를 쓰면 안 된다.**
- `probe`(`run_script`): 객체를 반환하면 그 JSON이 `text`로 온다. 새 프로젝트의 `duration`은 491520(128마디)이고, 유닛은 `kind: "output"`, `label: "Output"` 하나다.

### 2026-12-28 · opendaw.studio (버전 미기록) · Revamp 로우패스 `order`

절차: `npm run cli -- revamp-order`. 메모리 안의 임시 프로젝트(스튜디오에 열지 않음)에서 Vaporisateur 톱니파(55Hz, 대역 제한, 자체 필터 20kHz)를 Revamp에 통과시켜 48kHz로 렌더링한다. 로우패스를 끈 경우를 기준으로 삼고, 차단 주파수 1kHz에서 `order` 0~3을 렌더링한다. 0.5~1.5초 구간에서 Hann 창을 씌운 Goertzel로 배음 크기를 잰다.

기준 대비 감쇠(dB):

| order | 275 | 495 | 990 | 1980 | 4015 | 7975 Hz | 1980→4015 기울기 |
|---|---|---|---|---|---|---|---|
| 0 | 0.0 | −0.3 | −2.9 | −12.2 | −24.5 | −37.7 | −12.1 dB/oct |
| 1 | −0.1 | −0.5 | −5.8 | −24.4 | −49.1 | −75.4 | −24.2 dB/oct |
| 2 | −0.1 | −0.8 | −8.7 | −36.6 | −73.6 | −113.1 | −36.3 dB/oct |
| 3 | −0.1 | −1.1 | −11.7 | −48.8 | −98.1 | −140.2 | −48.3 dB/oct |

결론:
- **`order` k는 12×(k+1) dB/oct다** (0=12, 1=24, 2=36, 3=48). `Api.ts`의 `RevampPass` 주석(6, 12, 18, 24)은 틀렸다.
- 차단 주파수에서의 감쇠가 단마다 약 −3dB씩 늘어난다. 즉 q 0.707짜리 2극 필터를 `order`+1개 이어 붙인 구조로 보인다. **차단 주파수에서도 −3×(order+1)dB 깎인다.** 처방의 주파수를 정할 때 이것을 감안한다.
- 따로 지정하지 않으면 로우패스 기본값은 `order: 1`, `q: 0.7071`이다(기준 실행에서 읽은 값).
- 4015→7975 구간은 order 2~3에서 레벨이 −170~−200dBFS까지 내려가 수치 잡음이 섞인다. 기울기는 1980→4015 구간으로 판단했다.
- 업스트림에 `Api.ts` 주석 수정을 제안할 만하다.

### 2026-12-28 · opendaw.studio 빌드 `fd15acfc-48b9-4f13-b96c-326309ab7083` · 구간 밖 자동화와 빈 로우패스

빌드 ID는 오류 스택의 경로 `main/releases/fd15acfc-…/assets/ScriptWorker-….js`에서 읽었다.

절차: `npm run cli -- automation-test`. 메모리 안의 임시 프로젝트에서 55Hz 톱니파를 4마디 렌더링한다. 자동화 구간은 2마디에만 둔다. 기준(로우패스 꺼짐) 대비 배음 크기를 마디별로 비교한다.

결과:
- **20kHz로 켜 둔 로우패스는 투명하다.** order 0과 1 모두 275Hz~12kHz에서 변화가 0.0dB였다.
- **자동화가 있는 파라미터는 구간 밖에서도 가장 가까운 구간 끝 값을 유지한다.** 2마디에만 500Hz 구간을 두었는데, 1·3·4마디도 똑같이 걸렸다(990Hz −24.3dB). 정적 값(20kHz든 2kHz든)은 무시된다. 그래서 **바이브미디의 구간은 양 끝을 항상 "열림"(20kHz, 정규화 1)으로 끝낸다.**
- `lowPass.enabled`는 자동화할 수 있다. **장치 자체의 `enabled`(바이패스)는 `'enabled' cannot be automated` 오류를 낸다.** 타입(`ParameterPath`)은 허용하지만 실행이 거부한다.

### 2026-12-28 · 같은 빌드 · M1 실측 (`muffle`)

절차: Chrome에서 새 프로젝트를 열고 Local Relay로 연결한다. `npm run cli -- demo`로 Lead 아르페지오(Vaporisateur 톱니파, 12마디)를 넣고, `npm run cli -- muffle --track Lead --from 5 --to 8`을 실행한다.

결과:
- 4.75~9.25마디(앞뒤 1박 램프)에 구간 하나가 생겼다. 732Hz였고, 장치 패널에는 `732 Hz · 24 db · 0.707`로 보였다. **화면도 `order: 1`을 24dB로 표시한다**(3.3-9 실측과 일치).
- 전후 측정(대역 20-250 / 250-1k / 1k-4k / 4k-20k Hz):
  - 앞 2마디: 0.0 / 0.0 / 0.0 / 0.0dB
  - 구간: −0.1 / −1.6 / −20.3 / −66.5dB
  - 뒤 2마디: 0.0 / 0.0 / 0.0 / 0.0dB
- `--amount 1`로 다시 실행하자 장치와 트랙은 그대로 하나씩이었고, 400Hz로 바뀌었다(곡선을 고쳐 씀).
- **Cmd+Z 한 번에 두 번째 실행만, 한 번 더 누르면 첫 실행(Revamp와 자동화 트랙까지) 전부 되돌아갔다.**
- **빈 작업은 실행 취소 단계를 남기지 않는다.** 두 번째 muffle 뒤에 `probe`(빈 작업)를 돌렸는데, 첫 Cmd+Z가 곧바로 muffle을 되돌렸다.
- `mixdown`은 마지막 내용(노트)이 끝나는 곳까지만 렌더링하는 것으로 보인다. `project.duration`보다 짧았다. 노트가 없는 100~102마디의 측정 구간에서 오디오 프레임이 나오지 않았다. **[확인 필요]**

### 2026-12-28 · 같은 빌드 · 스크립트 동시 실행과 조용한 적용 실패

절차: `npm run cli -- drop-test`. 스크립트 A는 사본을 받아 1.5초를 기다린 뒤 Lead 음량을 −20으로 바꾸고 `openInStudio`를 부른다. A가 기다리는 동안 B가 Lead 음소거를 토글하고 `openInStudio`를 부른다.

결과:
- **openDAW는 `run_script` 두 개를 동시에 실행한다**(B가 A를 기다리지 않았다).
- A는 `{"volumeSet":-20}`으로 성공처럼 답했지만, 다시 읽은 음량은 −9 그대로였다. B의 음소거만 적용됐다. 화면에는 "The project changed while the script ran. Run it again." 알림이 떴다. **SPEC 3.3-3을 실측으로 확인했다.**
- 같은 방식으로 `shapeSound` 도중(20ms 뒤)에 "사용자" 편집을 넣었다. 그러자 다시 읽기 확인이 `SilentFailureError`를 냈고, 곡에는 아무 변화가 없었다(스크래치 하네스, 저장소 밖).
- 따라서 `Studio`는 호출을 한 번에 하나씩 보낸다. 바이브미디가 스스로 자기 변경을 떨어뜨리지 않기 위해서다.
- UI 클릭은 확장 프로그램을 거치면 약 1초가 걸려, 적용 창(1초 미만) 안에 넣지 못했다.

### 2026-12-28 · 같은 빌드 · MCP와 스킬로 "여기 먹먹하게"

절차:
1. Lead 데모 곡에서 반복 구간을 5~8마디로 맞추고 켠다. 선택은 비운다.
2. 별도 Claude Code를 실행한다: `claude -p "여기 먹먹하게 해줘" --mcp-config <vibemidi만 담은 임시 파일> --strict-mcp-config --allowedTools <vibemidi 도구, Skill>`. 스킬은 `.claude/skills/vibemidi`로 연결했다.
3. 같은 대화를 이어서 "Lead만"이라고 답한다.

결과:
- Claude는 스킬을 불러 `status` → `get_focus`(source `loop`, 5~8마디) → `get_song` 순으로 불렀다. 반복 구간에는 트랙이 없으므로 Lead와 Output 중 어느 쪽인지 물었다. 곡 정보가 모델 회사로 간다는 안내도 한 번 했다.
- "Lead만" 뒤에 `shape_sound`로 732Hz를 적용했다. 답에는 측정값(구간 안 1k-4k −20.3dB, 4k 이상 −66.5dB, 구간 밖 0dB), 실행 취소 방법, edit_id만 있었고 "좋게 들린다" 같은 말은 없었다.
- 대화를 이어 갈 때 MCP 서버가 새로 떴는데, openDAW가 다시 붙기(2초 주기) 전에 첫 호출이 와서 거절됐다. Claude는 `status`로 확인한 뒤 다시 시도했다. **그래서 도구가 연결을 최대 5초 기다리도록 고쳤다.**
- 도구 호출 전체가 화면에도 그대로 나타났다. compare에서 장치가 회색(우회)으로 바뀌었다가 돌아왔고, revert로 자동화 트랙과 Revamp가 사라졌다.
