# YouTube Downloader

YouTube 영상을 MP4로 다운로드할 수 있는 웹 애플리케이션입니다.

## 주요 기능

- YouTube URL 입력 시 영상 정보 자동 조회 (썸네일, 제목, 업로더, 재생시간)
- 해상도/코덱별 포맷 선택 (H.264 우선 정렬)
- 실시간 다운로드 진행률 표시 (SSE 기반)
- 비디오 + 오디오 자동 머지 후 MP4 파일 다운로드

## 기술 스택

- **Backend**: Node.js, Express 4
- **Frontend**: Vanilla HTML/CSS/JS (단일 파일)
- **다운로드 엔진**: [yt-dlp](https://github.com/yt-dlp/yt-dlp)

## 사전 요구사항

- **Node.js** 18 이상
- **yt-dlp** 설치 필요

```bash
# macOS
brew install yt-dlp

# 또는 pip
pip install yt-dlp
```

## 설치 및 실행

```bash
# 의존성 설치
npm install

# 서버 실행 (포트 3300)
npm start

# 개발 모드 (파일 변경 시 자동 재시작)
npm run dev
```

브라우저에서 `http://localhost:3300` 접속

## API

| Method | Endpoint | 설명 |
|--------|----------|------|
| GET | `/api/info?url={youtube_url}` | 영상 정보 및 포맷 목록 조회 |
| POST | `/api/download/start` | 다운로드 작업 시작 (jobId 반환) |
| GET | `/api/download/progress/:jobId` | 다운로드 진행률 SSE 스트림 |
| GET | `/api/download/file/:jobId` | 완료된 파일 다운로드 |

## 프로젝트 구조

```
youtube-downloader/
├── server.js          # Express 서버 및 yt-dlp 연동
├── public/
│   └── index.html     # 프론트엔드 (SPA)
├── package.json
└── README.md
```
