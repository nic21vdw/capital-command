import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { DiscoveryPage } from "@/components/discovery/discovery-page";

export const metadata = { title: "Client Discovery | CoLateral Marketing" };

export default function Page() {
  return (
    <AppShell>
      <Suspense fallback={null}>
        <DiscoveryPage />
      </Suspense>
    </AppShell>
  );
}
