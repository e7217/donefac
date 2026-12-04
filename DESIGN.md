# Donefac 디자인 지침

화면을 만들거나 고칠 때 따르는 규칙이다. 참고 제품은 Plane·Linear·Notion이며, 애매한 UX는 이들의 방식을 따른다.

## 원칙

- 업무 도구다. 매일 쓰는 화면은 정보 밀도와 작업 공간을 우선하고, 장식·광고 문구·중복 정보를 넣지 않는다.
- 위치는 상단 이동 경로(breadcrumb)와 묶음 탭으로 보여 준다. 같은 정보를 본문에서 다시 보여 주지 않는다.

## 페이지 헤더

- 본문 위에 아이브로(영문 대문자 머리말), 큰 페이지 제목, 슬로건·설명 문구를 두지 않는다.
- 각 화면의 `<h1>`은 `sr-only`로 남긴다. 화면 이동·패널 닫기 뒤 포커스 복귀, 화면 낭독기의 화면 이름, 브라우저 검사의 화면 확인에 쓰인다.
- 화면 동작 버튼(새로 만들기, 새로고침 등)은 그 화면의 도구 모음 줄에 둔다. 도구 모음이 없으면 동작만 있는 한 줄을 본문 맨 위에 오른쪽 정렬로 둔다.
- 예외: 프로젝트 개요의 프로젝트 이름과 설명은 위치 표시가 아니라 프로젝트 내용이므로 작게 보여 준다. 문서 제목처럼 사용자가 편집하는 제목도 예외다.

## 토큰과 컴포넌트

- 색은 `app/tokens.css`의 의미 토큰(`--bg-*`, `--fg-*`, `--border-*`, `--brand*`, 상태 `--danger|warning|success|info*`, 범주 `--chart-1~8`)만 사용한다. 글자 크기·굵기·모서리·그림자는 `app/globals.css`의 `@theme` 토큰(`--text-*`, `--font-weight-*`, `--radius-*`, `--shadow-*`)을 사용한다. 기능 CSS에 hex·rgb·px 글자 크기를 새로 쓰지 않는다. 업무·팀원·프로젝트 색처럼 데이터로 저장되는 색은 예외다.
- 모든 화면 요소는 `src/components/ui`의 shadcn 컴포넌트와 Tailwind 의미 유틸리티로 만든다. 레거시 `.btn`·`.btn-*`·`.icon-btn`·`.field`·`.card`·`.modal-*` 클래스는 삭제했으며 다시 쓰지 않는다. Tailwind 기본 색 팔레트는 비활성화되어 의미 색 유틸리티(`bg-surface-1`, `text-fg-secondary`, `border-border-subtle`, `bg-primary` 등)만 쓸 수 있다. 남은 기능 CSS는 레이어 밖에 있어 유틸리티보다 우선하므로 한 요소에서 같은 속성을 섞지 않는다. 기능 CSS는 데이터로 정해지는 위치·크기(간트 타임라인, 차트 막대)와 문서 본문 표시, 검사가 읽는 표시 클래스에만 남기고 의미 토큰만 쓴다.
- 선택 상자는 `NativeSelect`를 쓰고 Radix `Select`는 쓰지 않는다. 네이티브 `<select>`라야 `multiple`, 폼의 `name=` 값, 브라우저 기본 키보드·화면 낭독기 동작과 브라우저 검사의 `selectOption`·`combobox` 역할이 그대로 유지된다. 한 줄 입력은 `Input`, 여러 줄 입력은 `Textarea`, 체크박스·라디오는 `Checkbox`·`RadioGroup`, 표는 `Table`, 카드는 `Card`, 눌림 상태 버튼은 `Toggle`을 쓴다.
- 대화상자는 `Dialog`를 쓴다. 대화상자는 `z-[300]`, 알림 `.toast`는 350, 팝오버·메뉴·툴팁은 `z-[400]`이다. 간트 검토 창(`GanttReviewDialog`)과 일정 창(`ScheduleDialog`)은 예외로 비모달 Radix Dialog에 자체 배경·`aria-modal`·포커스 가두기를 더한다. 모달 Dialog는 나머지 화면을 `aria-hidden`으로 숨기는데, 검토 중에도 간트 차트 영역(`region` '간트 차트')을 읽고 가리켜야 하기 때문이다. 업무 상세 패널(`aside.issue-detail-panel`), 새 업무 창, 문서 발행 창은 자체 모달 껍데기를 유지한다. 그 위에 다른 계층이 열리거나 닫힌 채로 입력값을 보존해야 해서 Radix가 숨기거나 다시 마운트하면 안 된다. `window.confirm` 확인은 AlertDialog로 바꾸지 않는다.
- 비활성 버튼의 이유는 `title`로 알린다. 제목이 있는 비활성 `Button`은 툴팁이 보이도록 포인터 이벤트를 유지한다.
- 직접 만든 요소는 다음만 의도적으로 남긴다: 간트 타임라인의 막대·크기 조절 손잡이·날짜 칩과 위치 계산용 인라인 스타일, 월간 일정·날짜 범위의 달력 칸, TipTap 문서·업무 본문 내부와 읽기 전용 본문의 표·체크박스, 멘션·슬래시 메뉴의 `role=option` 목록, 행 전체를 누르는 목록 행·카드 버튼, 네이티브 `<details>`와 파일 입력. 네이티브 체크박스는 `indeterminate`(간트 전체 선택, 보이는 업무 전체 선택)나 `Shift+Space` 범위 선택(간트 행)이 필요할 때만 쓴다.
- 사이드바는 shadcn Sidebar(`collapsible="icon"`)다. 접힘 상태와 폭(200~360px)은 브라우저 `localStorage`의 `donefac.sidebar.v1`에 보기 설정으로 저장한다. Ctrl/⌘+B는 입력칸·문서 편집기·IME 입력 중과 대화상자가 열려 있거나 사이드바가 비활성(inert)일 때 무시한다. 680px 이하에서는 Sheet로 연다.
- 메뉴는 `src/components/navigation/nav-groups.ts`의 묶음(팀 개요·업무·사이클·문서)과 탭으로 관리한다. 새 화면은 사이드바 항목을 늘리기보다 기존 묶음의 탭이나 더보기에 넣는다. 해시 주소는 바꾸지 않는다.
- 워크스페이스 설정은 `src/features/workspace-settings-sections.ts`의 섹션에 카드를 추가한다. 섹션은 숨겨도 마운트를 유지한다.
