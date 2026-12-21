# Today Launch - 일일 메뉴 봇

매일 아침 세교푸드 구내식당 메뉴를 Slack으로 전송하는 자동화 봇입니다.

## 주요 기능

- `samton-windows`의 Windows 작업 스케줄러에서 평일 오전 8시 30분(KST) 자동 실행
- 네이버 블로그에서 중식/석식 메뉴 크롤링
- 사진 메뉴는 이미지로, 사진 없이 본문에 적힌 메뉴는 텍스트로 Slack 전송
- 에러 발생 시 Slack으로 알림

> Discord 알림은 현재 꺼져 있습니다. 전송 코드는 그대로 남아 있어 환경 변수만 넣으면 다시 켜집니다. 아래 [Discord 알림 다시 켜기](#discord-알림-다시-켜기) 참고.

### 사진 없는 메뉴 글

오늘 날짜의 글에 메뉴 이미지가 없으면 본문의 `<중식>`, `<석식>` 등 식사 구분과 그 아래
내용을 확인합니다. 메뉴가 있으면 줄바꿈과 식단 변경 안내를 보존해 텍스트로 보냅니다.
제목, 작성자 정보, 댓글은 포함하지 않으며 인사말이나 빈 본문만 있으면 기존처럼 오류를
알립니다. 사진과 본문이 함께 있으면 사진을 우선합니다. Discord를 다시 켜도 동일하게
텍스트 메뉴를 받을 수 있습니다.

긴 메뉴는 메시지 구역별 길이 제한에 맞춰 나눕니다. Slack은 본문 12,000자, Discord는
5,500자를 초과하면 일부만 표시했다는 안내와 블로그 링크를 제공합니다.

## 기술 스택

- **런타임:** Node.js 20 + TypeScript
- **크롤러:** Puppeteer
- **Slack:** Incoming Webhook (Block Kit)
- **CI/CD:** GitHub Actions

## 설치 및 설정

### 1. 저장소 복제

```bash
git clone <repository-url>
cd today-launch
```

### 2. 의존성 설치

```bash
npm install
```

### 3. 환경 변수 설정

`.env.example` 파일을 `.env`로 복사하고 Slack Webhook URL을 입력하세요:

```bash
cp .env.example .env
```

`.env` 파일 수정:

```
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/YOUR/WEBHOOK/URL
```

### 4. 로컬 실행

```bash
npm run dev
```

## 예약 실행 구조

GitHub 자체 `schedule` 이벤트는 사용하지 않습니다. `samton-windows`의 Windows 작업
스케줄러가 평일 오전 8시 30분에 GitHub Actions의 `workflow_dispatch` 진입점을 호출합니다.
GitHub Actions는 같은 한국 날짜에 성공한 실행이 있으면 후속 실행을 건너뛰어 수동 실행과
재시도가 Slack 메시지를 중복 전송하지 않게 합니다. 한국 시간 오후 2시(14:00)부터는
오늘 전송 기록이 없어도 전송을 건너뜁니다. 작업 준비나 메뉴 수집 중에 2시를 넘기는 경우도
메시지 전송 직전에 다시 확인하여 건너뜁니다.

블로그가 오늘 메뉴 글을 오전 8시 30분 이후에 올리는 날이 많습니다. 봇은 오늘 날짜의 글이
아직 없으면 실패 알림을 보내지 않고 5분마다 다시 확인하며, 글이 올라오는 즉시 메뉴를
보냅니다. 오전 11시 30분까지 글이 없을 때만 실패 알림을 보냅니다.

Windows 예약 작업 이름은 `Today Launch Daily Menu Dispatch`입니다. GitHub CLI 인증을
완료한 뒤 관리자 PowerShell에서 다음 명령으로 설치하거나 갱신합니다. 작업 정의는
재부팅 후에도 유지되며, 예약 시각을 지나서 로그인해도 가능한 즉시 실행을 요청합니다.
오후 2시 이후에 로그인하면 GitHub 작업은 실행되지만 메뉴는 전송하지 않습니다. GitHub
CLI가 대화형 사용자의 Windows Keyring을 사용하므로 실행 전에는 해당 사용자가 로그인해
있어야 합니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-scheduler.ps1
```

작업을 제거하려면 다음 명령을 사용합니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-scheduler.ps1 -Uninstall
```

## GitHub Actions 설정

1. 저장소의 **Settings** → **Secrets and variables** → **Actions**로 이동
2. 새로운 시크릿 추가:
   - 이름: `SLACK_WEBHOOK_URL`
   - 값: Slack Incoming Webhook URL

3. `samton-windows` 예약 작업 또는 아래 수동 실행으로 워크플로우가 시작됩니다

### 수동 실행

워크플로우를 수동으로 실행할 수 있습니다:

1. **Actions** 탭으로 이동
2. **Daily Menu Bot** 워크플로우 선택
3. **Run workflow** 클릭

같은 날 이미 성공한 전송이 있거나 한국 시간 오후 2시 이후이면 기본적으로 전송을
건너뜁니다. 전송 기록과 시간 제한을 무시하고 의도적으로 보내야 할 때만 `force_send`를
선택합니다. 로컬 실행에서도 같은 시간 제한을 적용하며 `FORCE_SEND=true`로 우회할 수 있습니다.

## Slack Webhook URL 얻는 방법

1. [Slack API 앱 관리 페이지](https://api.slack.com/apps)에서 앱 생성 (또는 기존 앱 선택)
2. **Incoming Webhooks** 메뉴에서 기능 활성화
3. **Add New Webhook to Workspace** 클릭
4. 메시지를 받을 채널 선택 후 권한 허용
5. 생성된 **Webhook URL** 복사 (`https://hooks.slack.com/services/...`)

## Discord 알림 다시 켜기

Discord 전송 코드(`src/discord.ts`)는 그대로 남아 있고, 환경 변수 `DISCORD_WEBHOOK_URL`이 있을 때만 동작합니다. 다시 켜려면:

1. 로컬: `.env`에 `DISCORD_WEBHOOK_URL` 추가
2. GitHub Actions: 저장소 시크릿에 `DISCORD_WEBHOOK_URL`을 등록하고, `.github/workflows/daily-menu.yml`의 `DISCORD_WEBHOOK_URL` 주석을 해제

Discord Webhook URL은 **서버 설정** → **연동** → **웹후크**에서 발급합니다.

## 개발 명령어

```bash
npm install          # 의존성 설치
npm run dev          # 개발 모드로 실행 (tsx 사용, 핫 리로드)
npm run build        # TypeScript를 JavaScript로 컴파일
npm start            # 컴파일된 JavaScript 실행 (dist/ 폴더)
npm run lint         # ESLint 실행
npm test             # 빌드 후 중복 방지, 실제 브라우저 DOM, 채널 메시지 테스트
```

테스트는 Puppeteer의 로컬 브라우저와 HTML fixture를 사용합니다. Slack/Discord 전송은
가짜 응답으로 대체하므로 실제 채널에 메시지를 보내지 않습니다. 브라우저가 설치되어
있지 않으면 `npx puppeteer browsers install chrome`으로 설치해 주세요.

## 기여하기

이슈를 등록하거나 Pull Request를 제출해주세요!

## 라이선스

MIT
