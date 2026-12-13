import type { createBrowserRouter } from "react-router-dom";

type AppRouter = ReturnType<typeof createBrowserRouter>;

/**
 * 앱 라우터를 담아 두는 자리. 명령(`commands/registry.ts`)이 라우터를 써야 하는데, `routes` 는 `AppShell` 을 import 하고
 * `AppShell` 이 팔레트(→ 명령)를 그려서 직접 import 하면 모듈 순환이 된다. 예전에는 부를 때 `import("../routes")` 로
 * 읽었는데, `routes` 는 이미 첫 화면 번들에 있어 조각이 나뉘지 않고 빌드 경고만 남겼다. `routes` 가 만들 때 여기 넣는다.
 */
let current: AppRouter | null = null;

export function setAppRouter(r: AppRouter): void {
  current = r;
}

export function appRouter(): AppRouter | null {
  return current;
}
