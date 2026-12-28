# 블라인드 비교 (M3)

같은 곡, 같은 요청, 같은 모델로 두 방식을 비교한다.

- **vibemidi**: 바이브미디 MCP 도구와 스킬
- **baseline**: openDAW 공식 릴레이와 같은 도구(`get_api`, `run_script` 등). `baseline-relay.ts`가 openDAW의 지침과 도구를 그대로 넘긴다

곡은 POP909-CL의 16마디 발췌다(`tasks.ts`). 곡 자료와 결과 오디오는 저장소에 넣지 않는다(`eval/blind/out/`은 git 제외).

## 만들기

openDAW가 바이브미디(Desktop이든 `npm run mcp`든)에 연결된 상태에서 실행한다. 실행하면 openDAW의 열린 프로젝트를 새 프로젝트로 바꾼다.

```
node --disable-warning=ExperimentalWarning eval/blind/run.ts        # 과제 전부 (이미 있는 결과는 건너뜀)
node --disable-warning=ExperimentalWarning eval/blind/run.ts T3     # 특정 과제만
node --disable-warning=ExperimentalWarning eval/blind/sheet.ts      # out/kit/ 평가 키트 생성
```

- `out/audio/`: 원본 WAV (원곡, 과제별 두 방식)
- `out/log/runs.json`: 실행 기록. 모델, 비용, 부른 도구, 마지막 답, 트랙별 바뀐 노트 수(요청 구간 안/밖), 마디별 원곡 대비 차이(dB)
- `out/answer-key.json`: 과제별 X/Y가 어느 방식인지. 모든 결과가 생긴 뒤 한 번 정하고(과제 절반씩 반대로), 화면에 출력하지 않는다. **평가자에게 보내지 않고, 직접 평가할 사람은 열어 보지 않는다**
- `out/kit/`: 평가자에게 보낼 폴더 (`index.html`과 MP3). 압축해서 보내고, 받은 사람은 `index.html`을 브라우저로 연다

## 집계

평가자가 보낸 `blind-result-*.json`을 모아서:

```
node --disable-warning=ExperimentalWarning eval/blind/score.ts 결과1.json 결과2.json ...
```

과제별, 전체로 요청 반영(1~5), 음악적 품질(1~5), 요청 밖 변화(0~2), 선호 횟수를 방식별로 낸다.

## 2차 키트 (브랜치 improve/sound-recipes, 2026-12-29)

`VIBEMIDI_BLIND_OUT=eval/blind/out-v2`로 만든다.
- 바뀐 처방(멀리서 T4, 라디오 T6)만 브랜치 코드로 다시 녹음했다. 나머지 녹음은 1차와 같다.
- X/Y는 새로 섞었다.
- 측정상 라디오는 구간 밖이 −5 dB에서 −150 dB로(변화 없음) 바뀌었다. 멀리서는 구간 안 변화가 커졌다.
- 1차를 들어 본 사람은 녹음을 알아볼 수 있으니, **새 평가자**에게 보낸다. 평가 키트는 `eval/blind/out-v2/kit/`이다.
