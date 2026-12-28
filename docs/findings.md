# openDAW 실험 기록

실제 openDAW에서 돌려 보고 알게 된 동작만 적는다. 항목마다 날짜, openDAW 버전(커밋이나 화면의 버전), 절차, 결과를 남긴다. 코드를 읽고 알게 된 것은 `SPEC.md` 3장에 적는다.

## 아직 확인할 것 (M0)

- [x] 직접 만든 WebSocket 서버에 openDAW가 접속하고 도구 5개를 보낸다 (2026-12-28)
- [x] `get_context`와 `run_script`가 동작한다 (2026-12-28)
- [x] 접속할 때 `Origin` 헤더 값 (2026-12-28, `https://opendaw.studio`)
- [x] Revamp `order` 0~3의 실제 기울기 (2026-12-28, 12×(order+1) dB/oct)
- [ ] `get_context`만 불렀을 때 작업 대화상자가 뜨는지, `end_task`로 닫히는지 (SPEC 3.3-5). 2026-12-28에는 보지 못함. 너무 빨라서 놓쳤을 수 있다
- [ ] 아무것도 바꾸지 않은 작업(`probe`)이 실행 취소 목록에 빈 단계를 남기는지. 2026-12-28에 눈에 띄는 것은 없었으나 목록을 직접 열어 확인하지는 않음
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
