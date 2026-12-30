import type { Metadata } from "next";
import { ClipLibraryPage } from "@/components/engine/ClipLibrary";
import { Shell } from "@/components/hq/Shell";

export const metadata: Metadata = { title: "Clips — WhiteShadow" };

export default function ClipsPage() {
  return (
    <Shell>
      <ClipLibraryPage />
    </Shell>
  );
}
