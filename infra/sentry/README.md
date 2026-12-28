# Sentry

sentry.io `skkuding` 조직의 설정(팀, 프로젝트, DSN, 알림, 업타임·크론 모니터)을 Terraform으로 관리합니다.

## 알림

| 알림 | 프로덕션 | 스테이지 |
| --- | --- | --- |
| 서비스 접속 장애 (업타임) | Discord 프로덕션 채널 + `codedang` 팀 메일 | Discord 스테이지 채널 |
| 서버 신호 끊김 (크론) | Discord 프로덕션 채널 + `codedang` 팀 메일 | Discord 스테이지 채널 |
| 사용자 제보 | Discord 프로덕션 채널 + `codedang` 팀 메일 | Discord 스테이지 채널 |
| 화면 오류 (처음 생긴 것, 다시 생긴 것) | 이슈 담당자 메일 (담당자가 없으면 조직의 활성 멤버 전체) | 없음 |

- Discord 채널은 Alertmanager가 쓰는 채널과 같습니다. 채널 ID는 Discord 개발자 모드에서 채널을 우클릭해 "ID 복사"로 얻습니다.
- 서버 신호는 서버마다 하나씩 뜨는 `node-heartbeat` 파드(`infra/k8s/node-heartbeat`)가 1분마다 보냅니다. 서버를 클러스터에 추가하거나 이름을 바꾸면 `heartbeat.tf`의 `heartbeat_nodes`도 고치세요. 모니터가 없는 서버의 신호는 버려집니다.
- 업타임, 서버 신호, 제보 메일은 Sentry `codedang` 팀 멤버에게 갑니다. 받는 사람을 바꾸려면 Sentry 화면에서 팀 멤버를 바꾸세요.

## 실행 전 준비

- **`TF_VAR_sentry_token`**: Sentry의 `terraform` Internal Integration에서 본인 토큰을 발급받아 `.envrc.local`에 넣으세요. 방법은 루트의 `.envrc.local.example`에 있습니다.
  - 토큰은 사람마다 따로 발급합니다. 공유하지 말고, 그만둔 사람의 토큰은 Sentry에서 삭제하세요.
- **AWS 자격 증명**: state가 S3(`codedang-tf-state`)에 있습니다.

## Sentry 화면에서 직접 설정하는 것

- **조직**: Terraform에서는 조회만 합니다. 실수로 조직이 삭제되는 일을 막기 위해서입니다.
- **멤버와 권한**: Integration 토큰으로는 멤버를 관리할 수 없습니다.
- **`terraform` Internal Integration과 토큰**
- **Discord·GitHub 연동 설치**: Terraform에서는 설치된 연동을 조회만 할 수 있습니다.
- **소스맵 업로드용 CI 토큰, 장애 진단 에이전트용 읽기 전용 토큰**
  - CI 토큰은 Organization Auth Token으로 발급해 GitHub 저장소 secret `SENTRY_AUTH_TOKEN`에 넣습니다. 스테이지·프로덕션 배포 때 프론트 이미지를 빌드하면서 소스맵을 올리는 데 씁니다.
  - 에이전트 토큰은 `ai-agent` Internal Integration(Project · Issue & Event · Organization Read)에서 클러스터마다 발급해 `infra/k8s/ai-agent/overlays/*/sentry-token.yaml`에 둡니다.
    - Sentry는 Project Read만으로도 Seer 자동 실행 설정과 모바일 빌드 검사 설정을 바꿀 수 있게 열어 둡니다. 이름·알림 같은 나머지 설정은 바꿀 수 없습니다.

## Output

- `frontend_dsn`: 프론트엔드 SDK가 쓰는 공개 DSN입니다. 브라우저 번들에 그대로 들어가는 값이라 비밀이 아닙니다.
- `infra_crons_url`: 서버 신호를 받는 주소입니다. `___MONITOR_SLUG___` 자리에 모니터 slug가 들어갑니다. 프로젝트만 알려 주는 값이라 비밀이 아닙니다.
  - 다만 이 주소를 아는 사람은 누구나 "정상" 신호를 보낼 수 있어서, 마음먹으면 서버 장애를 가릴 수 있습니다. 그런 일이 생기면 `terraform apply -replace=sentry_key.infra`로 키를 바꾸고 `infra/k8s/node-heartbeat`의 주소를 고치세요.
