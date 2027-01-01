# 바이브미디 사용법

openDAW에 열린 곡을 Claude에게 말로 부탁해 분석하고, 고치고, 새로 만든다. 저장소: https://github.com/soysaucecrab/vibemidi

## 1. 설치

**Claude Code (권장)**

```
claude plugin marketplace add soysaucecrab/vibemidi
claude plugin install vibemidi@vibemidi
```

서버와 스킬이 함께 들어간다. 첫 실행 때 의존성을 한 번 설치하므로 잠깐 걸린다. Node.js 24 이상이 필요하다.

**Claude Desktop**

1. [Releases](https://github.com/soysaucecrab/vibemidi/releases)에서 `vibemidi.mcpb`를 받는다.
2. Claude Desktop 창에 끌어다 놓거나 더블클릭해 설치한다.

번들에는 스킬이 없다. 대신 서버 안내문이 기본 규칙을 알려 준다.

**npm** (게시 승인 뒤)

`npx vibemidi`로 MCP 서버만 실행한다. 클라이언트 설정에 `{"command": "npx", "args": ["vibemidi"]}`를 넣는다.

## 2. openDAW 연결

1. 브라우저에서 https://opendaw.studio 를 연다.
2. 메뉴(왼쪽 위 openDAW) → **Connect Agent…** → **Local Relay** → **Connect**를 누른다.
3. 아래쪽 상태줄에 "Agent Connected"가 보이면 된다.

- 공식 openDAW 릴레이와 같은 포트(8790)를 쓴다. **둘 중 하나만** 켠다.
- Claude Code와 Claude Desktop을 함께 써도 된다. 먼저 뜬 바이브미디가 포트를 열고, 나머지는 그 연결을 함께 쓴다.

## 3. 이렇게 부탁한다

Claude에게 평소 말로 부탁하면 된다. 마디와 트랙을 말하면 가장 정확하다. 말하지 않으면 openDAW에서 선택한 구간, 켜 둔 반복 구간, 열린 편집기 순으로 찾는다. 그래도 모르면 묻는다.

| 하고 싶은 것 | 예 | 쓰는 도구 |
|---|---|---|
| 곡 이해 | "이 곡 조가 뭐야?", "5~8마디 코드 진행 알려줘", "베이스가 뭐 치고 있어?" | `analyze`, `read_notes` |
| 소리 바꾸기 (처방 19개) | "Lead 5~8마디 먹먹하게", "2절 피아노를 옛날 라디오처럼", "멀리서 들리게", "넓게", "떨리게" | `shape_sound` |
| 연주와 음 바꾸기 | "2절 베이스를 덜 바쁘게", "사람이 친 것처럼", "짧게 끊어서", "옥타브 올려" | `transform_notes` |
| 음 직접 넣기 | "5마디에 도-미-솔 2분음표로 넣어줘" | `write_notes` |
| 빈 마디 채우기 | "Piano LH 9마디 비어 있어, 채워줘" → "2번으로 바꿔줘" | `fill_bars` |
| 새 곡 만들기 | "웅장한 오르간 곡 만들어줘", "게임용 8마디 루프 만들어줘", "토카타와 푸가" | `compose_section` |
| 자동화와 믹서 | "9~12마디 페이드아웃", "베이스 전체를 좀 줄여", "피아노 왼쪽으로" | `set_automation`, `set_mixer` |
| 트랙 추가 | "오르간 트랙 하나 추가해줘", "녹음 바이올린 트랙 만들어줘" | `add_track` |
| 현악기답게 연주 | "바이올린이 기계 같아", "현악기답게 연주해줘" | `perform` |
| 검사와 측정 | "화성 틀린 데 있어?", "여기 고음이 많아?", "트랙 사이 균형 어때?" | `check`, `measure` |
| 비교와 되돌리기 | "적용 전 소리로 들려줘", "방금 바꾼 거 되돌려줘" | `compare`, `revert` |

**새 곡을 만들 때는** Claude가 먼저 묻는다. 용도(게임, 영상, 감상, 연습), 길이, 분위기, 악기다. 답하면(전부 "알아서 해줘"도 된다) 설계도 표를 보여 준다. 승인하면 구간별로 작곡해 openDAW에 넣는다.

**녹음 악기.** `add_track`은 신시사이저 음색 말고도 실제 악기 녹음으로 트랙을 만든다.
- openDAW에 들어 있는 녹음: 르네상스 파이프오르간(`organ-renaissance`), 업라이트 피아노(`piano-upright`), 하프(`harp`)
- 따로 받아야 하는 녹음: 바이올린 독주. 길게 켜기(`violin`), 짧게 튕기기(`violin-spiccato`), 손가락으로 뜯기(`violin-pizzicato`), 빠르게 떨기(`violin-tremolo`)
  - 저장소에서 `sh scripts/fetch-vsco-violin.sh`를 실행하면 `samples/`에 받아진다. 약 136MB이고, 출처는 VSCO 2 Community Edition(CC0)이다.
  - 다른 곳에 두었다면 `VIBEMIDI_SAMPLES`로 그 폴더를 알려 준다.
  - 처음 트랙을 만들 때 녹음이 openDAW로 들어간다(몇 초).
- 바이올린 선율이 기계처럼 들리면 `perform`을 부탁한다. 악구의 셈여림, 활 잇기, 긴 음 부풀리기를 넣는다. 녹음 바이올린 트랙이면 짧게 끊는 음과 빠른 음을 옆에 만든 "○○ 튕기기" 트랙으로 옮긴다. 길게 켜기 녹음으로는 빠른 음이 뭉개지기 때문이다. 한 트랙에 그대로 두려면 "튕기기로 나누지 말고"라고 말한다.

## 4. 되돌리기와 안전

- 수정 하나는 openDAW **실행 취소 한 번**이면 지워진다.
- `revert`로 특정 수정만 되돌릴 수도 있다. 대화를 새로 시작해도 최근 200개까지 기억한다.
- 요청하지 않은 마디와 트랙은 바꾸지 않는다. 소리 처방은 요청 구간 밖의 소리를 샘플 단위까지 그대로 둔다.
- 쓴 뒤에는 다시 읽어 확인한다. openDAW가 조용히 적용을 버리면 알린다.
- 사용자가 직접 만든 영역이나 자동화 위에는 덮어쓰지 않고 이유를 말한다.
- 소리에 대해서는 측정값으로만 말한다. 들어 보는 것은 사용자의 몫이다.
- 곡 정보(트랙 이름, 노트)는 사용하는 Claude의 모델 회사로 전송된다. 바이브미디는 API 키를 받지 않는다.

## 5. 문제가 생기면

| 증상 | 할 일 |
|---|---|
| "openDAW is not connected" | openDAW에서 Connect Agent → Local Relay → Connect를 다시 누른다 |
| "Port 8790 is in use" | 공식 릴레이를 끈다. 다른 바이브미디가 쥐고 있다면 그 연결을 함께 쓰니 그대로 두면 된다 |
| "openDAW did not apply the change" | 곡을 잠깐 만지지 말고 같은 부탁을 다시 한다 |
| "looping region" | 반복 영역의 반복분을 실제 음으로 펼친 뒤 다시 부탁한다(openDAW에서 영역 펼치기) |
| 새 도구가 안 보인다 | Claude Desktop 또는 Claude Code를 다시 시작한다 |

## 6. 블라인드 청취 평가 (개발용)

- 2차 키트: `eval/blind/out-v2/kit/index.html`을 브라우저로 연다. 원곡, X, Y를 듣고 답한 뒤 **결과 파일 저장**을 누른다. 정답표(`answer-key.json`)는 열지 않는다.
- 집계: `VIBEMIDI_BLIND_OUT=eval/blind/out-v2 node --disable-warning=ExperimentalWarning eval/blind/score.ts <결과 파일>`
- 키트와 곡 자료는 저장소에 없다(POP909 저작권). 만드는 법은 `eval/blind/README.md`에 있다.

## 7. 개발자용

`README.md`의 "개발" 절과 `CLAUDE.md`를 본다. 명세는 `docs/SPEC.md`, openDAW 실측 기록은 `docs/findings.md`에 있다.
