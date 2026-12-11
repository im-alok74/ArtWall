import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeUser, purgeTestData, q } from "@/test/fixtures";
import { setChainPipelinePaused } from "@/features/blockchain-admin/actions/chain";
import { pipelineState } from "@/features/blockchain/pipeline-pause";

/** 0111: the app's chain pipeline switch. Blockchain Admin only, a reason to pause, audited. */
afterAll(async () => {
  await q(`update chain_pipeline_state set paused = false, reason = null, changed_by = null where id = 1`);
  await purgeTestData();
});

describe("chain pipeline pause (0111)", () => {
  it("only a Blockchain Admin can pause, with a reason; the crons then read it as paused", async () => {
    await q(`update chain_pipeline_state set paused = false, reason = null where id = 1`);
    expect((await pipelineState()).paused).toBe(false);

    actAs(await makeUser("admin")); // admin without the Blockchain Admin role
    expect((await setChainPipelinePaused({ paused: true, reason: "test" })).ok).toBe(false);

    const chainAdmin = await makeUser("admin");
    await grantTestAdminRole(chainAdmin.id, "blockchain_admin");
    actAs(chainAdmin);
    expect(await setChainPipelinePaused({ paused: true })).toMatchObject({ ok: false, error: expect.stringMatching(/why/i) });
    expect((await setChainPipelinePaused({ paused: true, reason: "suspected operator key leak" })).ok).toBe(true);
    expect(await pipelineState()).toMatchObject({ paused: true, reason: "suspected operator key leak" });
    expect((await setChainPipelinePaused({ paused: true, reason: "again" })).ok).toBe(false); // already paused

    expect((await setChainPipelinePaused({ paused: false })).ok).toBe(true);
    expect(await pipelineState()).toMatchObject({ paused: false, reason: null });

    const audit = await q<{ action: string }>(
      `select action from pw_audit_log where subject_type = 'chain_pipeline' and actor_id = $1 order by id`,
      [chainAdmin.id],
    );
    expect(audit.map((a) => a.action)).toEqual(["chain_pipeline.paused", "chain_pipeline.resumed"]);
  });
});
