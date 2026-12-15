import { Suspense } from "react";

import { TodayActivityDashboard } from "@/features/activity/today-dashboard";

export default function DailyActivityPage() {
  return (
    <Suspense fallback={null}>
      <TodayActivityDashboard />
    </Suspense>
  );
}
