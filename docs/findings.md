# openDAW 실험 기록

실제 openDAW에서 돌려 보고 알게 된 동작만 적는다. 항목마다 날짜, openDAW 버전(커밋이나 화면의 버전), 절차, 결과를 남긴다. 코드를 읽고 알게 된 것은 `SPEC.md` 3장에 적는다.

## 아직 확인할 것 (M0)

- [x] 직접 만든 WebSocket 서버에 openDAW가 접속하고 도구 5개를 보낸다 (2026-12-28)
- [x] `get_context`와 `run_script`가 동작한다 (2026-12-28)
- [x] 접속할 때 `Origin` 헤더 값 (2026-12-28, `https://opendaw.studio`)
- [ ] Revamp `order` 0~3의 실제 기울기 (SPEC 3.3-9)
- [ ] `get_context`만 불렀을 때 작업 대화상자가 뜨는지, `end_task`로 닫히는지 (SPEC 3.3-5)
- [ ] 아무것도 바꾸지 않은 작업(`probe`)이 실행 취소 목록에 빈 단계를 남기는지
- [ ] `run_script` 결과 형식: 반환이 없으면 정확히 `ok`인지 (객체 반환은 JSON으로 오는 것을 확인)
- [ ] https 페이지에서 `ws://127.0.0.1`로 접속할 때 브라우저가 권한(로컬 네트워크 접근)을 묻는지

## 기록

### 2026-12-28 · opendaw.studio (버전 미기록) · 첫 연결

절차: `npm run cli -- context`를 실행하고 openDAW 메뉴 > Connect Agent... > Local Relay > Connect를 누른다. 이어서 `npm run cli -- probe`를 실행한다. 새 프로젝트 "Untitled"에 Output 유닛만 있는 상태였다.

결과:
- openDAW가 `Origin: https://opendaw.studio`로 접속했다. 도구는 `get_api, run_script, begin_task, end_task, get_context` 순서로 5개였고, SPEC 3.2와 같다.
- `get_context`: `{"project":"Untitled","editingDevice":null,"editingRegion":null,"selection":[],"playhead":0,"loop":{"enabled":false,"from":0,"to":15360}}`. 반복 구간이 꺼져 있어도 `from`과 `to`에는 값(0~4마디)이 들어 있다. **`loop.enabled`를 보지 않고 범위를 쓰면 안 된다.**
- `probe`(`run_script`): 객체를 반환하면 그 JSON이 `text`로 온다. 새 프로젝트의 `duration`은 491520(128마디)이고, 유닛은 `kind: "output"`, `label: "Output"` 하나다.
