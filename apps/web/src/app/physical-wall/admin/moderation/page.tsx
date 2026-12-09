import type { Metadata } from "next";

import { AdminModeration } from "@/features/physical-wall/components/admin-moderation";
import { ContentReports } from "@/features/physical-wall/components/content-reports";
import { ArtworkBlocks } from "@/features/physical-wall/components/artwork-blocks";
import { hasAdminRole, requireRolePage } from "@/features/physical-wall/authorize";

export const metadata: Metadata = {
  title: "Moderation",
  robots: { index: false, follow: false },
};

export default async function AdminModerationPage() {
  const actor = await requireRolePage("admin", "/physical-wall/admin/moderation");
  return (
    <div className="flex flex-col gap-12">
      <AdminModeration />
      {(await hasAdminRole(actor, "content_admin")) && (
        <>
          <ContentReports />
          <ArtworkBlocks />
        </>
      )}
    </div>
  );
}
