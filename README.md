# Today Launch - 일일 메뉴 봇

매일 아침 세교푸드 구내식당 메뉴를 Slack으로 전송하는 자동화 봇입니다.

## 주요 기능

- 평일 오전 7시 50분(KST) 자동 실행
- 네이버 블로그에서 중식/석식 메뉴 크롤링
- Slack Incoming Webhook으로 이미지 전송
- 에러 발생 시 Slack으로 알림

> Discord 알림은 현재 꺼져 있습니다. 전송 코드는 그대로 남아 있어 환경 변수만 넣으면 다시 켜집니다. 아래 [Discord 알림 다시 켜기](#discord-알림-다시-켜기) 참고.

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

## GitHub Actions 설정

1. 저장소의 **Settings** → **Secrets and variables** → **Actions**로 이동
2. 새로운 시크릿 추가:
   - 이름: `SLACK_WEBHOOK_URL`
   - 값: Slack Incoming Webhook URL

3. 평일 오전 7시 50분(KST)에 자동으로 실행됩니다

### 수동 실행

워크플로우를 수동으로 실행할 수 있습니다:

1. **Actions** 탭으로 이동
2. **Daily Menu Bot** 워크플로우 선택
3. **Run workflow** 클릭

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
```

## 기여하기

이슈를 등록하거나 Pull Request를 제출해주세요!

## 라이선스

MIT
