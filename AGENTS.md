# Donefac 개발 규칙

## 제품 목표

Jira·Confluence의 팀 업무를 대체하고 Plane·Docmost의 사용 방식을 참고하는 독립 제품이다. 초기 사용자는 20명 이하이다. 복잡한 보안, SSO, 기업용 계정 체계는 현재 범위에서 제외한다. 기존 운영 서비스나 데이터를 개발용으로 변경하지 않는다.

## 소스와 데이터

- `shared/types.ts`가 웹/API의 공통 타입 계약이다.
- 업무·문서·관계는 서버의 영속 저장소가 원본이다. 브라우저 저장소는 보기 설정과 미저장 초안 보관에만 사용한다.
- 변경은 버전 충돌을 검사하고 미저장 내용을 조용히 버리지 않는다.
- `data/`, 연결 토큰, 암호화 키, 브라우저 검사 결과는 Git에 포함하지 않는다.
- 구현 범위와 남은 작업은 `docs/PLAN.md`, `docs/STATUS.md`에 실제 상태대로 기록한다. 첫 파일럿을 전체 제품 완료로 재정의하지 않는다.

## 화면과 디자인 시스템

- 색은 `app/tokens.css`의 의미 토큰(`--bg-*`, `--fg-*`, `--border-*`, `--brand*`, 상태 `--danger|warning|success|info*`, 범주 `--chart-1~8`)만 사용한다. 글자 크기·굵기·모서리·그림자는 `app/globals.css`의 `@theme` 토큰(`--text-*`, `--font-weight-*`, `--radius-*`, `--shadow-*`)을 사용한다. 기능 CSS에 hex·rgb·px 글자 크기를 새로 쓰지 않는다. 업무·팀원·프로젝트 색처럼 데이터로 저장되는 색은 예외다.
- 모든 화면 요소는 `src/components/ui`의 shadcn 컴포넌트와 Tailwind 의미 유틸리티로 만든다. 레거시 `.btn`·`.btn-*`·`.icon-btn`·`.field`·`.card`·`.modal-*` 클래스는 삭제했으며 다시 쓰지 않는다. Tailwind 기본 색 팔레트는 비활성화되어 의미 색 유틸리티(`bg-surface-1`, `text-fg-secondary`, `border-border-subtle`, `bg-primary` 등)만 쓸 수 있다. 남은 기능 CSS는 레이어 밖에 있어 유틸리티보다 우선하므로 한 요소에서 같은 속성을 섞지 않는다. 기능 CSS는 데이터로 정해지는 위치·크기(간트 타임라인, 차트 막대)와 문서 본문 표시, 검사가 읽는 표시 클래스에만 남기고 의미 토큰만 쓴다.
- 선택 상자는 `NativeSelect`를 쓰고 Radix `Select`는 쓰지 않는다. 네이티브 `<select>`라야 `multiple`, 폼의 `name=` 값, 브라우저 기본 키보드·화면 낭독기 동작과 브라우저 검사의 `selectOption`·`combobox` 역할이 그대로 유지된다. 한 줄 입력은 `Input`, 여러 줄 입력은 `Textarea`, 체크박스·라디오는 `Checkbox`·`RadioGroup`, 표는 `Table`, 카드는 `Card`, 눌림 상태 버튼은 `Toggle`을 쓴다.
- 대화상자는 `Dialog`를 쓴다. 대화상자는 `z-[300]`, 알림 `.toast`는 350, 팝오버·메뉴·툴팁은 `z-[400]`이다. 간트 검토 창(`GanttReviewDialog`)과 일정 창(`ScheduleDialog`)은 예외로 비모달 Radix Dialog에 자체 배경·`aria-modal`·포커스 가두기를 더한다. 모달 Dialog는 나머지 화면을 `aria-hidden`으로 숨기는데, 검토 중에도 간트 차트 영역(`region` '간트 차트')을 읽고 가리켜야 하기 때문이다. 업무 상세 패널(`aside.issue-detail-panel`), 새 업무 창, 문서 발행 창은 자체 모달 껍데기를 유지한다. 그 위에 다른 계층이 열리거나 닫힌 채로 입력값을 보존해야 해서 Radix가 숨기거나 다시 마운트하면 안 된다. `window.confirm` 확인은 AlertDialog로 바꾸지 않는다.
- 비활성 버튼의 이유는 `title`로 알린다. 제목이 있는 비활성 `Button`은 툴팁이 보이도록 포인터 이벤트를 유지한다.
- 직접 만든 요소는 다음만 의도적으로 남긴다: 간트 타임라인의 막대·크기 조절 손잡이·날짜 칩과 위치 계산용 인라인 스타일, 월간 일정·날짜 범위의 달력 칸, TipTap 문서·업무 본문 내부와 읽기 전용 본문의 표·체크박스, 멘션·슬래시 메뉴의 `role=option` 목록, 행 전체를 누르는 목록 행·카드 버튼, 네이티브 `<details>`와 파일 입력. 네이티브 체크박스는 `indeterminate`(간트 전체 선택, 보이는 업무 전체 선택)나 `Shift+Space` 범위 선택(간트 행)이 필요할 때만 쓴다.
- 사이드바는 shadcn Sidebar(`collapsible="icon"`)다. 접힘 상태와 폭(200~360px)은 브라우저 `localStorage`의 `donefac.sidebar.v1`에 보기 설정으로 저장한다. Ctrl/⌘+B는 입력칸·문서 편집기·IME 입력 중과 대화상자가 열려 있거나 사이드바가 비활성(inert)일 때 무시한다. 680px 이하에서는 Sheet로 연다.
- 메뉴는 `src/components/navigation/nav-groups.ts`의 묶음(팀 개요·업무·사이클·문서)과 탭으로 관리한다. 새 화면은 사이드바 항목을 늘리기보다 기존 묶음의 탭이나 더보기에 넣는다. 해시 주소는 바꾸지 않는다.
- 워크스페이스 설정은 `src/features/workspace-settings-sections.ts`의 섹션에 카드를 추가한다. 섹션은 숨겨도 마운트를 유지한다.


변경에 맞춰 `npm test`, `npm run typecheck`, `npm run build`와 필요한 브라우저 시나리오를 실행한다. 기존에 통과한 검사는 관련 변경·실패가 있을 때 반복한다. 브라우저 검사는 고유한 합성 데이터를 만들고 정리한다. 동시에 실행하는 Playwright 검사는 서로 다른 출력 디렉터리를 사용한다.

외부 GitLab 검사는 기본적으로 로컬 모의 서버를 사용한다. 실제 연결은 사용자가 설정한 주소와 자격 증명으로만 수행한다.
