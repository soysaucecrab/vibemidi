# 에이전트 평가 (SPEC 9)

사례 하나는 이렇게 돈다.
1. 연결된 openDAW에 곡을 준비한다(`setup`).
2. 바이브미디 스킬과 서버를 붙인 Claude Code에 요청(`turns`)을 화면 없이 보낸다.
3. 답한 문장이 아니라 **결과 곡**을 검사한다(`expect`).

```
node --disable-warning=ExperimentalWarning eval/agent/run.ts            # 사례 전부
node --disable-warning=ExperimentalWarning eval/agent/run.ts thin fill  # 일부만
```

- **실행 전 주의:** 사례마다 openDAW에 열린 프로젝트를 **비운다.** 실제 곡이 열려 있으면 돌리지 않는다.
- 결과는 `eval/agent/out/`에 남는다(git 제외).
- 사례 하나에 0.2~0.3달러쯤 든다.

## 사례 형식 (`cases/*.json`)

- `setup`: `compose_section`으로 쓸 설계도 파일(`base.json` 등)과 시작 마디. `sections`로 구간을 바꿀 수 있다.
- `turns`: 차례로 보내는 요청. 대화는 이어진다(`--resume`).
- `expect`에 쓸 수 있는 검사:
  - `tool_called`
  - `device`
  - `notes_unchanged`, `notes_unchanged_outside`
  - `notes_fewer`, `notes_in`
  - `bars_at_least`
  - `loop_enabled`
  - `check_passes`
  - `no_edits`
  - `reply_korean`, `reply_matches`

## 기록

- 2026-12-28(UTC): 5/5 통과, 1.10달러. 먹먹하게, 덜 바쁘게, 조 질문, 빈 마디 채우기, 게임용 루프 작곡.
