# openDAW 실험 기록

실제 openDAW에서 돌려 보고 알게 된 동작만 적는다. 항목마다 날짜, openDAW 버전(커밋이나 화면의 버전), 절차, 결과를 남긴다. 코드를 읽고 알게 된 것은 `SPEC.md` 3장에 적는다.

## 아직 확인할 것 (M0)

- [ ] 직접 만든 WebSocket 서버에 openDAW가 접속하고 도구 5개를 보낸다
- [ ] `get_context`와 `run_script`가 동작한다
- [ ] 접속할 때 `Origin` 헤더 값 (`https://opendaw.studio`로 오는지)
- [ ] Revamp `order` 0~3의 실제 기울기 (SPEC 3.3-9)
- [ ] `get_context`만 불렀을 때 작업 대화상자가 뜨는지, `end_task`로 닫히는지 (SPEC 3.3-5)
- [ ] 아무것도 바꾸지 않은 작업(`probe`)이 실행 취소 목록에 빈 단계를 남기는지
- [ ] `run_script` 결과 형식: 객체를 반환하면 JSON 문자열로 오는지, 반환이 없으면 정확히 `ok`인지
- [ ] https 페이지에서 `ws://127.0.0.1`로 접속할 때 브라우저가 권한(로컬 네트워크 접근)을 묻는지

## 기록
