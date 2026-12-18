# Mochi Pocket 🥚

바탕화면 위에 떠 있는 작은 다마고치풍 육성 게임입니다.
하트 버튼 세 개가 달린 고양이 귀 기기 안에서 하얀 찹쌀떡 같은 펫 **모찌**를 알부터 키워요.

Tauri 2 + React + TypeScript로 만들었습니다.

## 기능

- **성장 단계**: 알 → 아기(1분 뒤 부화) → 어린이(부화 1시간 뒤) → 어른(부화 24시간 뒤)
  - 어른이 될 때 돌봄 실수가 3번 이하면 **후드 모찌**, 그보다 많으면 **그냥 모찌**로 자라요.
- **돌보기 메뉴**: 밥 / 간식 / 놀아주기(좌우 맞히기 미니게임) / 청소 / 약 / 불 켜기·끄기 / 상태 보기
- **시간에 따라 변하는 상태**: 배부름, 기분, 기운이 줄어들고, 똥을 싸고, 방치하면 아파요.
  - 간식을 한꺼번에 많이 주면 배탈이 나요.
  - 밤(23시~7시)에는 졸려하고, 불을 꺼주면 더 빨리 기운을 회복해요.
  - 체력이 0이 되면 별나라로 여행을 떠나고 새 알을 받을 수 있어요.
- **앱을 꺼둔 동안**: 시간이 절반 속도로 흐르고(최대 12시간), 꺼둔 사이에는 떠나지 않아요.
- 화면을 클릭하면 쓰다듬어 줄 수 있어요.
- **처음 실행하면 사용법 안내(6쪽)**가 나와요. 나중에 메뉴 막대의 "사용법 보기"로 다시 볼 수 있어요.
- 항상 위에 떠 있는 투명 창, 드래그로 이동, 메뉴 막대(트레이) 메뉴, 창 위치 기억.

## 조작

| 버튼 | 키보드 | 평소 | 메뉴가 열렸을 때 | 미니게임 |
| --- | --- | --- | --- | --- |
| 왼쪽 하트 (A) | `←` `1` `A` | 메뉴 열기 | 다음 아이콘 | 왼쪽 |
| 가운데 하트 (B) | `Enter` `Space` `2` `S` | 상태 보기 | 선택 | — |
| 오른쪽 하트 (C) | `Esc` `→` `3` `D` | 말 걸기 | 닫기 | 오른쪽 |

메뉴 막대의 아이콘에서 보이기/숨기기, 항상 위에, 효과음, 크기(작게·보통·크게), 사용법 보기, 새 알로 다시 시작, 종료를 할 수 있어요.

## 개발

필요한 것: Node 20+, Rust (stable), [Tauri 2 사전 준비물](https://v2.tauri.app/start/prerequisites/)

```bash
npm install
npm run tauri:dev      # 데스크톱 앱으로 실행
npm run dev            # 브라우저에서 UI만 실행 (http://localhost:1430, 저장은 localStorage)
npm test               # 게임 규칙 단위 테스트
npm run tauri:build    # 배포용 앱 빌드 (.app / .dmg / .msi)
npm run icons          # 스프라이트로 앱 아이콘·트레이 아이콘 다시 만들기
```

세이브 파일은 OS의 앱 데이터 폴더에 `save.json`으로 저장됩니다
(macOS: `~/Library/Application Support/dev.youngryul.mochipocket/`).

## 기기 연동 (Supabase)

로그인 없이 **연동 코드**로 여러 기기에서 같은 모찌를 키울 수 있어요. 메뉴 막대의 **기기 연동…**을 열고
(브라우저 실행 때는 기기 아래 "기기 연동" 버튼)

1. 지금 모찌가 있는 기기에서 **연동 코드 만들기** → `ABCD-EFGH` 같은 코드가 10분 동안 표시돼요.
2. 다른 기기에서 **코드 입력하기** → 코드를 넣으면 그 기기도 같은 모찌를 키워요(코드는 한 번만 쓸 수 있어요).

Supabase 설정이 없으면 지금처럼 이 기기에만 저장돼요.

설정

1. [Supabase](https://supabase.com)에서 프로젝트를 준비해요(다른 앱과 같은 프로젝트를 써도 메일·로그인 설정은 건드리지 않아요).
2. **Authentication → Sign In / Providers**에서 **Allow anonymous sign-ins**를 켜요.
3. SQL Editor에서 `supabase/migrations`의 SQL 두 개를 이름 순서대로 실행해요(Supabase CLI를 쓰면 `supabase db push`).
4. `.env.example`을 `.env.local`로 복사하고, Project Settings → API의 URL과 anon(publishable) 키를 넣은 다음 다시 빌드해요.

동작 방식

- 기기마다 익명 계정이 생기고(처음 연동할 때), 모찌를 함께 키우는 기기들은 하나의 "household"에 들어가요. 세이브는 household에 하나 있어요.
- 저장은 지금처럼 로컬 `save.json`에 먼저 하고, 1.5초 뒤 클라우드에 올려요. 인터넷이 끊겨도 로컬 저장은 계속되고, 연결되면 다시 올려요.
- 클라우드 세이브에는 `revision`(버전 번호)이 있어요. 마지막으로 본 버전보다 그사이 다른 기기가 저장했으면 덮어쓰지 않고 그 기기의 모찌를 가져와요.
- 다른 기기의 저장은 Realtime으로 바로 받아요.
- 코드를 입력한 기기는 자기 모찌 대신 함께 키우던 모찌를 데려와요.
- **연동 해제**를 하면 그 기기는 지금 모찌를 그대로 들고 혼자 키워요. 마지막 기기가 해제하면 클라우드 세이브도 지워져요.
- 익명 계정은 앱 데이터에 저장돼요. 한 기기에서 앱 데이터를 지우면 그 기기는 다른 기기에서 코드를 다시 받아 이어야 해요.
- 두 기기를 동시에 켜 두고 거의 같은 순간에 돌보면 한쪽 행동이 사라질 수 있어요. 한 번에 한 기기에서 돌보는 게 좋아요.

## 배포 (GitHub Releases)

`v`로 시작하는 태그를 푸시하면 GitHub Actions(`.github/workflows/release.yml`)가 macOS(유니버설)와 Windows 설치 파일을 빌드해 **초안(draft) 릴리스**에 올려요.

1. `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`의 버전을 올려요.
2. 커밋한 뒤 `git tag vX.Y.Z && git push origin main --tags`.
3. 워크플로가 끝나면 GitHub의 Releases에서 초안을 확인하고 **Publish release**를 눌러요.

- 설치 파일은 이름이 고정된 사본도 올라가서 `releases/latest/download/MochiPocket-windows-setup.exe`, `.../MochiPocket-macos.dmg`로 항상 최신 버전을 받을 수 있어요(Publish 이후).
- 기기 연동을 켠 채로 빌드하려면 레포 Settings → Secrets and variables → Actions에 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`를 넣어요. 없으면 이 기기에만 저장하는 앱으로 빌드돼요.
- 코드 서명은 하지 않아서 처음 실행할 때 Windows SmartScreen이나 macOS Gatekeeper 경고가 떠요.

### 자동 업데이트

앱은 켜고 20초 뒤, 그리고 6시간마다 최신 **공개된(Publish)** 릴리스의 `latest.json`을 확인해요. 새 버전이 있으면 뒤에서 받아 두고, 세이브를 저장한 다음 설치하고 다시 켜져요. 메뉴 막대의 **업데이트 확인**으로 바로 확인할 수도 있어요. 초안 릴리스는 `releases/latest`에 잡히지 않으니 Publish 해야 업데이트가 퍼져요.

- 업데이트 파일은 서명돼 있어야 받아들여요. 공개 키는 `src-tauri/tauri.conf.json`의 `plugins.updater.pubkey`에 있고, 개인 키는 레포에 넣지 않아요.
- 레포 Secrets에 `TAURI_SIGNING_PRIVATE_KEY`(개인 키 파일 내용)와 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`를 넣어야 워크플로가 서명된 업데이트 파일과 `latest.json`을 만들어요.
- 개인 키를 잃어버리면 이미 설치된 앱에 업데이트를 보낼 수 없어요(새 키로 만든 버전을 다시 설치해야 해요). 따로 백업해 두세요.
- 개발 빌드(`tauri dev`)에서는 자동 확인을 하지 않아요.

## 구조

```
src/
  game/
    engine.ts       게임 규칙 (순수 함수: 시간 경과, 행동, 진화) + engine.test.ts
    sprites.ts      도트 캐릭터를 코드로 생성 (몸통·귀·후드 → 자동 외곽선 → 표정)
    renderer.ts     48×48 LCD 화면 그리기 (방, 펫, 똥, 효과)
    dialogue.ts     말풍선 대사
  store/gameStore.ts  버튼 입력·미니게임·저장을 묶는 zustand 스토어
  store/syncStore.ts  기기 연동: 연동 코드, 클라우드 업로드·충돌 처리·실시간 수신
  components/       기기 외형(SVG), 화면, 상태창, 기기 연동 시트
  lib/              Tauri 호출(세이브), Supabase(cloud.ts), 효과음
supabase/migrations/  household·연동 코드·세이브 테이블, RLS, 연동·저장 함수
src-tauri/
  src/lib.rs        창·플러그인 설정, 세이브 명령
  src/save.rs       save.json 읽기/쓰기 (임시 파일 → rename)
  src/tray.rs       메뉴 막대 메뉴
  src/updater.rs    자동 업데이트 (GitHub Releases의 latest.json)
scripts/            아이콘 생성 스크립트
```

게임 규칙의 수치는 `src/game/engine.ts`의 `RULES`에 모여 있어서 난이도 조절이 쉬워요.

## 크레딧

- 폰트: [Galmuri](https://github.com/quiple/galmuri) by Lee Minseo — SIL Open Font License 1.1
- 캐릭터와 기기 디자인은 이 프로젝트를 위해 새로 그린 것입니다.
