# 노드 업데이트

`playbooks/upgrade_os.yml`(Debian 패키지)과 `playbooks/upgrade_k8s.yml`(kubeadm/kubelet/kubectl)은
이미 운영 중인 kubeadm 클러스터의 노드를 **한 대씩** 정비합니다. `playbooks/discover_cluster.yml`은 두 플레이북이 처음에 실행하는
클러스터 확인 단계이고, 단독으로 실행하면 상태만 보여 줍니다.
한 노드라도 실패하면 그 자리에서 멈추고 다음 노드로 넘어가지 않습니다.

## 원칙

- **클러스터 구성은 클러스터에서 읽습니다.** inventory의 `k8s_cluster`는 SSH로 접속할 수 있는 서버 목록이고,
  실제로 어떤 노드가 붙어 있는지는 `kubectl get nodes`로 판단합니다(`node_name`으로 짝지음).
  노드를 붙이거나 떼어도 플레이북을 고칠 필요가 없고, inventory에 서버만 있으면 됩니다.
  클러스터에는 있는데 inventory에 없는 노드가 있으면 시작하지 않습니다.
- **kubectl은 서버에서 실행합니다.** 정비 중이 아닌 control-plane에서 `admin.conf`로 실행하므로 관리 PC에 kubeconfig가 필요 없고,
  정비 중인 노드가 꺼져 있어도 클러스터를 확인할 수 있습니다. 필요한 것은 SSH 접속과 sudo 비밀번호뿐입니다.
- **확인하고 나서 진행합니다.** 노드마다 정비 전후로 다음을 확인합니다.
  - 모든 노드 `Ready`
  - etcd 모든 멤버 healthy, 알람 없음, control-plane을 빼도 quorum 유지
  - Longhorn이 있으면 attached 볼륨이 모두 `healthy` (정비 후에는 복제본 재구성이 끝날 때까지 대기)
  - 시작할 때보다 비정상 Pod가 늘어난 Deployment/StatefulSet 등이 없음 (원래 고장 나 있던 것은 정비 탓으로 보지 않음)
- **동시에 한 명만** 정비합니다. 검증과 확인 질문이 끝나면 `kube-system/codedang-node-maintenance` Lease를 만들고, 끝나면 지웁니다.
  - lock을 잡기 전에 정비할 서버에 모두 접속되는지 확인합니다. 접속이 안 되면 아무것도 바꾸지 않고 멈춥니다.
  - 노드를 바꾸기 전에 멈추면(확인 질문 거절, 클러스터 이상, drain 실패 등) lock을 풀고 끝납니다.
  - 노드를 바꾼 뒤에 멈추면 lock이 남습니다. 노드 상태를 확인한 뒤 `-e break_lock=true`로 다시 실행합니다.
    `break_lock`은 누가 언제 잡은 lock인지 보여 주고 `yes`를 받은 뒤에 지웁니다.
  - Ctrl-C로 끊으면 정리 단계가 실행되지 않아 lock과 cordon이 그대로 남습니다. `discover_cluster.yml`로 상태를 확인하고 다시 실행합니다.
    (정비가 cordon한 노드와 재배치가 cordon한 노드는 annotation으로 표시되어 다음 실행이 이어서 처리합니다)

## 준비

관리 PC에 다음이 있어야 합니다.

- Ansible (ansible-core 2.16 이상)
- collection: `ansible-galaxy collection install -r requirements.yml` (`community.general` 사용)
- Python `dnspython` 모듈: 노드 IP를 DNS에서 읽는 데 씁니다. (`playbooks/group_vars/k8s_cluster.yml`)
- 노드 SSH 접속(공개키 등록은 `playbooks/setup_ssh_keys.yml`)과 노드의 sudo 비밀번호

kubeconfig는 필요 없습니다.

## 사용법

```bash
cd infra/ansible

# 클러스터 구성, 상태, 정비 순서만 보기
ansible-playbook -i inventory/stage playbooks/discover_cluster.yml --ask-become-pass

# OS: 계획(노드별 설치될 패키지)만 보기 → 실행
ansible-playbook -i inventory/stage playbooks/upgrade_os.yml --ask-become-pass -e plan_only=true
ansible-playbook -i inventory/stage playbooks/upgrade_os.yml --ask-become-pass

# Kubernetes: 목표 버전을 지정해 계획 → 실행
ansible-playbook -i inventory/stage playbooks/upgrade_k8s.yml --ask-become-pass -e k8s_target_version=1.35.2 -e plan_only=true
ansible-playbook -i inventory/stage playbooks/upgrade_k8s.yml --ask-become-pass -e k8s_target_version=1.35.2
```

- 항상 stage에서 먼저 실행하고, 문제가 없으면 production에 실행합니다.
- 일부 노드만 정비하려면 `--limit` 대신 `-e target_nodes=skkuding-2,skkuding-3`을 씁니다.
  (`--limit`을 쓰면 클러스터를 확인할 control-plane까지 빠지므로 막아 두었습니다)
- 설정은 `playbooks/vars/maintenance.yml`에 있고 모두 `-e`로 바꿀 수 있습니다.
- 정비 후 확인은 조건이 맞을 때까지 다시 시도하며(`FAILED - RETRYING`), 기본 출력에는 이유가 보이지 않습니다. 무엇을 기다리는지 보려면 `-v`를 붙입니다.

## 정비 순서와 확인 질문

정비 순서는 플레이북이 정합니다. `discover_cluster.yml` 출력의 `rollout`에서 확인할 수 있습니다.

- OS: 위험이 적은 노드부터 합니다. 일반 worker → 일반 control-plane → local PV가 있는 노드 → endpoint 노드
- Kubernetes: control-plane을 모두 끝낸 뒤 worker(kubeadm 절차). control-plane 안에서도 위험이 적은 노드부터 하고,
  endpoint 노드는 마지막입니다. 첫 노드가 `kubeadm upgrade apply`를 하므로, 실패했을 때 영향이 큰 endpoint·local PV 노드에서 시작하지 않습니다.
  (kubeadm 1.28부터 kube-proxy·CoreDNS는 마지막 control-plane이 끝난 뒤에 올라가므로, endpoint 노드를 먼저 올릴 이유가 없습니다)
  worker만 골라 실행할 때 아직 올리지 않은 control-plane이 있으면 시작하지 않습니다.
- 이전 실행이 정비하다 멈춘 노드(`codedang.dev/maintenance-cordoned`)는 맨 앞에 둡니다. 그 노드가 돌아오기 전에는
  다른 노드의 정비 전 확인이 통과하지 못하기 때문입니다.

서비스 중단 예상은 시작할 때가 아니라 노드마다 정비 직전의 클러스터 상태로 다시 계산합니다.
(앞 노드를 비우면서 복제본 1개짜리 Pod가 다음 노드로 옮겨 가기 때문입니다)

다음 노드는 정비하면 서비스 중단을 피할 수 없으므로, 진행 전에 `yes` 입력을 받습니다. 운영진에게 미리 공지합니다.

| 노드 | 이유 |
| --- | --- |
| 특정 노드에 묶인 PV(local-path 등)가 있는 노드 | 그 PV를 쓰는 Pod(Redis, RabbitMQ, MinIO, Prometheus 등)는 노드가 돌아올 때까지 다른 노드에서 뜨지 못함 |
| 실행 중인 Pod가 모두 그 노드에 있는 Deployment/StatefulSet이 있는 노드 (복제본 1개 등) | drain하는 동안 그 워크로드가 멈춤. `discover_cluster.yml` 출력에서 노드별 개수를 볼 수 있음 |
| `controlPlaneEndpoint`가 가리키는 노드 | 각 노드의 `/etc/hosts`가 endpoint를 첫 control-plane IP로 보고 있어서, kubeadm 업그레이드나 재부팅으로 이 노드의 API 서버가 멈추는 동안(각각 2~3분) 모든 노드의 kube-proxy와 worker 노드의 kubelet이 API에 접속하지 못함. worker는 약 40초 뒤 NotReady가 되어 그 Pod가 서비스에서 빠지고, 5분(기본 toleration)을 넘기면 Pod가 쫓겨남. control-plane 노드의 kubelet은 자기 API 서버를 써서 영향 없음 (stage 실측) |

endpoint 문제는 VIP(kube-vip)나 노드별 로컬 프록시로 바꾸면 사라집니다. 그 전까지는 이 노드를 사람이 지켜보는 시간에 정비합니다.

## OS 업데이트 (`upgrade_os.yml`)

노드마다 다음 순서로 진행합니다. 설치할 패키지도 없고 재부팅도 필요 없는 노드는 drain하지 않고 건너뜁니다.

1. `apt-get update` 후 `apt-get --simulate --with-new-pkgs upgrade`로 설치 예정 목록 확인. 지워지는 패키지가 있으면 멈춤
2. 클러스터 확인 → (필요하면) 확인 질문 → drain
3. 업데이트 전 상태(네트워크 설정, `*.dpkg-*` 파일 목록, 메모리)를 노드의 `/var/lib/codedang/os-update-baseline.json`에 저장
4. `kubelet`, `kubeadm`, `kubectl`, `containerd.io`, `kubernetes-cni`, `cri-tools`를 hold한 채 `apt-get upgrade` (수정된 설정 파일은 유지: `--force-confold`)
5. 네트워크 설정(`/etc/network`, `/etc/netplan`, `/etc/systemd/network`)이 바뀌었거나 `*.dpkg-*` 파일이 생겼으면 **재부팅하지 않고 멈춤**
6. 커널·마이크로코드·systemd·libc 등이 바뀌었거나, 교체된 옛 라이브러리를 아직 쓰는 프로세스가 있으면 재부팅
   (`reboot_on_stale_libraries`, 기본 켜짐. 부팅 때 initramfs에서 시작한 프로세스는 제외)
7. 메모리가 1GB 넘게 줄었으면 **uncordon하지 않고 멈춤** (노후 메모리 모듈)
8. 저장한 업데이트 전 상태를 지우고 Ready → uncordon → 클러스터가 원래대로 돌아올 때까지 대기

5와 7은 2026년 8월 서버 패키지 업그레이드(TAS-2859)에서 실제로 겪은 문제(netplan 설정 이동, 메모리 8GB 감소)를 막기 위한 것입니다.
3에서 저장한 상태는 정비가 끝나야 지워지므로, 멈춘 뒤 다시 실행해도 **처음 실행 전 상태와 다시 비교**합니다. 원인이 남아 있으면 다시 멈춥니다.
바뀐 설정이나 줄어든 메모리를 확인하고 받아들였다면 `-e accept_os_update_changes=true`를 붙여 지금 상태를 새 기준으로 삼습니다.

멈춘 노드는 cordon된 채로 남습니다. 원인을 해결한 뒤 `-e target_nodes=<노드> -e break_lock=true`로 다시 실행합니다.

- 플레이북이 cordon한 노드에는 `codedang.dev/maintenance-cordoned` annotation이 있어서, 다시 실행하면 이어서 진행하고 uncordon합니다.
  이 노드는 이어서 정비하는 동안 자기 자신이 NotReady이거나 자기 etcd 멤버가 죽어 있어도 정비 전 확인을 통과합니다.
  (다른 노드와 나머지 etcd 멤버는 정상이어야 하고, 이 노드를 빼도 quorum이 유지되어야 합니다)
  정비 전부터 사람이 cordon해 둔 노드는 끝나도 uncordon하지 않습니다.
- 재부팅이 필요한 패키지를 설치한 뒤 멈췄다면 `/run/codedang-reboot-pending`이 남아 있어서, 다시 실행하면 재부팅합니다.
  이 표시가 남은 노드는 재부팅 없이 다시 서비스에 넣지 않습니다. (예: OS 업데이트 옵션 없이 `upgrade_k8s.yml`로 이어서 실행한 경우 멈춤)
- 노드가 cordon된 동안 Pending이 된 Pod는 다시 실행할 때 "시작 시점에 이미 비정상"으로 잡혀 자동 확인에서 빠집니다. 끝난 뒤 직접 확인합니다.

`-e plan_only=true`는 hold를 바꾸지 않습니다. 아직 hold되지 않은 패키지가 있으면 계획에 표시하고, 실제 실행에서 hold합니다.

inventory에는 있지만 클러스터에 붙어 있지 않은 서버는 기본으로 건너뜁니다. `-e include_detached=true`를 주면 drain 없이 업데이트합니다.

## Kubernetes 업그레이드 (`upgrade_k8s.yml`)

1. 목표 버전을 `-e k8s_target_version=<x.y.z>`로 지정합니다. minor는 한 번에 하나씩만 올릴 수 있습니다. (1.34 → 1.35 → 1.36)
2. minor 업그레이드라면 먼저 확인합니다. 플레이북도 시작할 때 체크리스트를 보여 주고 `yes`를 받습니다.
   - Kubernetes CHANGELOG의 Urgent Upgrade Notes와 제거되는 API
   - Longhorn, Flannel, Argo CD, ingress controller 등의 지원 버전 (필요하면 먼저 올림)
   - `containerd.io` 지원 버전 (`-e containerd_package_version=<버전>`으로 함께 올릴 수 있음)
3. `-e plan_only=true`로 계획을 확인하고 실행합니다.
   - minor 업그레이드면 응답한 **모든** API 서버의 메트릭(`apiserver_requested_deprecated_apis`)에서 목표 버전에 제거되는 API 호출이 있는지 보고, 있으면 멈춥니다.
     이 메트릭은 각 API 서버가 시작한 뒤의 호출만 셉니다. 플레이북은 확인한 기간을 보여 주고, 하루보다 짧으면 경고합니다.
     **아무것도 나오지 않아도 그 기간에 호출이 없었다는 뜻일 뿐**이므로 manifest도 함께 확인합니다. (예: pluto)
   - 패키지 리비전(`1.35.1-1.1`의 `-1.1`)은 저장소에서 찾습니다. 목표 버전이 저장소에 없으면 아무것도 설치하기 전에 멈춥니다.
   - `kubeadm upgrade apply` 직전에 etcd 스냅샷과 `/etc/kubernetes/pki`를 관리 PC의 `~/codedang-backups/<클러스터>/<시각>/`에 받습니다.
     스냅샷은 받기 전에 `etcdutl snapshot status`로 확인합니다.
     **클러스터 Secret과 CA 개인키가 암호화되지 않은 채 들어 있으므로** 저장소나 공유 폴더에 두지 않고, 업그레이드가 안정되면 지우거나 암호화해 보관합니다.
   - 노드를 바꾸기 전에 멈추면 Kubernetes apt 저장소 설정을 원래 minor로 되돌립니다.
4. 끝나면 인증서 만료일을 보여 줍니다. 관리 PC에 오래된 `admin.conf` 복사본이 있다면 새로 받고, Flannel 등 add-on을 따로 올립니다.
5. `inventory/<env>/hosts`의 `k8s_version`을 새 버전으로 바꾸는 PR을 올립니다. 새 노드를 붙일 때 이 버전을 씁니다.

목표 버전을 inventory의 `k8s_version`에서 읽지 않는 이유: `k8s_version`을 먼저 올린 상태에서 노드 구성 플레이북을 다시 실행하면
kubeadm 절차 없이 kubelet이 바뀔 수 있습니다. inventory는 업그레이드가 끝난 뒤 실제 버전에 맞춥니다.

노드마다 drain을 kubeadm보다 먼저 합니다. kubeadm이 그 노드의 etcd·API 서버를 재시작하는 동안 그 노드의 kubelet(로컬 API 서버를 씀)이
1분 넘게 NotReady가 되고, 그 노드의 Pod가 서비스에서 빠집니다. 먼저 옮겨 두면 노드당 중단이 한 번으로 줄어듭니다.

kubeadm은 `/etc/kubernetes/tmp`에 etcd 데이터와 manifest 백업을 남기고 지우지 않습니다. 플레이북은 이번 백업은 롤백용으로 두고
`kubeadm_backup_retention_days`(기본 7일)보다 오래된 것만 지웁니다.

`-e include_os_updates=true`를 주면 같은 drain 안에서 OS 패키지 업데이트(`upgrade_os.yml`과 같은 단계, 필요하면 재부팅)도 합니다.
노드마다 drain·재부팅이 한 번으로 끝나므로 서비스 중단도 한 번입니다. Kubernetes가 이미 목표 버전인 노드는 OS 업데이트만 하고,
OS 업데이트할 것이 없는 노드는 `apt-get upgrade`를 하지 않습니다.
`upgrade_k8s.yml`만 실행하면 OS 패키지는 바꾸지 않고 재부팅도 하지 않습니다. (kubelet 교체에는 재부팅이 필요 없음)

이미 목표 버전인 노드는 건너뛰므로, 중간에 멈추면 원인을 해결하고 같은 명령으로 다시 실행합니다.

### 실제 클러스터에서 검증한 것 (stage, 2026-12-10~11)

| 실행 | 검증된 것 |
| --- | --- |
| `upgrade_k8s.yml` 1.34.13 → 1.35.12 | kubeadm 업그레이드 전체 흐름(`apply`, `node`), etcd·PKI 백업, 정비 전후 확인, lock. 당시 순서는 kubeadm → drain |
| `rebalance_pods.yml` | 재배치 (66 / 22 / 1 → 29 / 28 / 32) |
| `upgrade_k8s.yml` + `include_os_updates=true` (12-10 18:15) | OS 업데이트 + 재부팅 + 끝의 재배치 (Kubernetes는 이미 최신이라 OS 부분만) |
| `upgrade_k8s.yml` 1.35.12 그대로 + `containerd_package_version=2.4.2-4` + `include_os_updates=true` + `force_reboot=true` (12-11 01:00, 30분) | drain → `kubeadm upgrade node` 순서, endpoint 마지막 순서(`skkuding-2 → 3 → 1`), `containerd.io` 업그레이드와 `kubernetes-cni` 일시 unhold/hold, 업데이트 전 상태 저장·비교·삭제, 교체된 라이브러리 감지(GNOME 프로세스), 재부팅, 메모리 비교, 재배치(13 / 40 / 36 → 24 / 30 / 35), lock 해제 |

아직 실제로 실행하지 않은 것:
- `kubeadm upgrade apply`를 drain 뒤에 하는 경로와 `etcdutl snapshot status` 확인 (다음 minor 업그레이드. stage Longhorn 1.11.1이 Kubernetes 1.36을 지원하지 않아 1.36은 Longhorn을 먼저 올린 뒤에 함)
- worker 노드 경로 (stage에 worker가 없음, production의 `skkuding-4f-5`)
- 중간에 멈춘 뒤 이어서 정비하는 경로 (가짜 클러스터와 분리된 시험으로만 확인)
- 확인 질문(`yes` 입력)과 `break_lock` 확인 (stage 실행은 `assume_yes=true`)

1.34.13 → 1.35.12 실행 때 측정한 서비스 영향 (kubeadm → drain 순서):

| 구간 | 영향 |
| --- | --- |
| `skkuding-1`(endpoint, local PV) `kubeadm upgrade apply` | endpoint 주소의 API 서버 약 2.5분 응답 없음, 노드 NotReady 약 80초. 이 노드 Pod 전체가 서비스에서 빠짐 |
| `skkuding-1` drain → kubelet 교체 | local PV 서비스(MinIO, RabbitMQ, Grafana 등) 약 1.5~2.5분 중단 |
| 합계 (`skkuding-1`) | RabbitMQ 약 3.9분, MinIO 약 3.1분, Grafana 약 2.3분, frontend 약 4분 (두 번에 나뉨) |
| `skkuding-2`, `skkuding-3` drain | 복제본 1개인 frontend·admin-api가 있던 노드에서 약 50초 중단 |

OS 업데이트 + 재부팅 실행 때: 노드당 약 4분 20초~5분 40초 (drain 약 1분, 재부팅~Ready 약 2분 40초가 대부분).
local PV 서비스는 `skkuding-1` 정비 동안 약 6~6.7분 한 번, frontend와 API는 drain마다 40~60초 끊겼습니다.

12-11 실행 때는 `skkuding-1` 정비 동안 API도 약 6분 끊겼습니다. drain으로 옮겨 간 client-api Pod가 방금 배포된 이미지를
받는 데 약 2분 30초가 걸렸고, 그 뒤에는 RabbitMQ(데이터가 `skkuding-1`에만 있음)가 돌아올 때까지 재시작을 반복했습니다.
client-api는 RabbitMQ에 연결하지 못하면 종료되므로, RabbitMQ가 있는 노드를 정비하는 동안 API도 멈춥니다. (production은 `skkuding-4f-1`)

## Pod 재배치 (`rebalance_pods.yml`)

노드를 한 대씩 drain하면 먼저 돌아온 노드에 Pod가 몰리고, Kubernetes는 스스로 다시 나누지 않습니다.
`upgrade_os.yml`과 `upgrade_k8s.yml`은 실제로 drain한 노드가 있으면 마지막에 한 번 재배치합니다. (`-e rebalance_after_maintenance=false`로 끔)
따로 실행하거나 계획만 보려면 `rebalance_pods.yml`을 씁니다.

```bash
ansible-playbook -i inventory/stage playbooks/rebalance_pods.yml --ask-become-pass -e plan_only=true
ansible-playbook -i inventory/stage playbooks/rebalance_pods.yml --ask-become-pass
```

0. 이전 재배치가 Ctrl-C 등으로 끊겨 남긴 cordon(`codedang.dev/rebalance-cordoned`)이 있으면 먼저 풉니다.
1. DaemonSet을 뺀 Running Pod 수가 평균보다 20% 넘게, 그리고 5개 이상 많은 노드 중 **가장 많은 한 대**를 "몰린 노드"로 봅니다.
   (NoSchedule taint가 있는 노드는 계산에서 뺍니다)
2. 몰린 노드에 Pod가 있는 Deployment 중 옮길 수 있는 것을 고릅니다. 하나를 더할 때마다 몰린 노드가 평균에 더 가까워지는 경우만 더합니다.
   다음 Deployment는 건드리지 않습니다.
   - `kube-system`, `kube-flannel`, `longhorn-system`, `argocd` namespace
   - `Recreate`, 또는 `maxUnavailable`/`maxSurge` 설정상 재시작하는 동안 모든 복제본이 멈추는 것
   - PVC, hostPath, hostPort를 쓰는 것
   - nodeSelector/필수 nodeAffinity로 특정 노드에 묶인 것, 필수 podAntiAffinity나 `DoNotSchedule` topology spread가 있는 것
   - 지금 Ready가 아닌 것, 그리고 모든 StatefulSet
3. 계획을 보여 주고 `yes`를 받습니다. (`assume_yes=true`면 묻지 않음)
4. 몰린 노드를 잠시 cordon하고(annotation으로 표시) 5개씩 `kubectl rollout restart` 후 끝날 때까지 기다립니다.
   Deployment 전체가 재시작되므로 다른 노드에 있던 복제본도 새로 뜨고, 긴 연결(웹소켓 등)은 끊길 수 있습니다.
5. 성공/실패와 관계없이 cordon과 표시를 되돌리고, 재배치 후 노드별 Pod 수를 보여 줍니다.

## 접속 경로

플레이북과 inventory에는 각자 환경에만 있는 접속 정보(점프 호스트 등)를 넣지 않습니다. 필요하면 각자 설정합니다.

```text
# ~/.ssh/config (권장: Ansible은 OpenSSH 설정을 그대로 씀)
Host *.skkuding.dev
  ProxyJump <내 점프 호스트>
```

한 번만 쓰려면 `-e '{"ansible_ssh_common_args": "-J <점프 호스트>"}'`를 붙입니다. (`key=value` 형식은 값의 공백에서 잘립니다)
