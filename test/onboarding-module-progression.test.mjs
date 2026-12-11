import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { loadOnboardingSource as load } from "./helpers/onboarding-harness.mjs";

const manifest = load("src/lib/onboarding/manifest.ts");
const policy = load("src/lib/onboarding/policy.ts");
const progression = load("src/lib/onboarding/module-progression.ts");

function makeEligibilityContext(overrides = {}) {
  return {
    tenantId: "tecfag",
    operatorId: "op_test_1",
    role: "agent",
    isCommercialConsultant: false,
    allowedChannels: ["whatsapp", "livechat"],
    hasPersonalWhatsappConnection: false,
    canPairPersonalWhatsapp: false,
    permissions: {
      views: {
        commercialHome: false,
        chat: true,
        crm: true,
        tasks: true,
        contacts: true,
        wallet: true,
      },
      chat: {
        canViewQueueMine: true,
        canViewQueueAll: true,
        canViewAllChats: true,
        restrictToOwnChats: false,
        canViewQueueWaiting: true,
        canViewQueueBot: true,
        canViewQueueClosed: true,
        canCaptureChat: true,
        canTransferChat: true,
        canFinishChat: true,
        canOverrideChat: false,
        canSendInternalNotes: true,
        canEditClientInfo: true,
        canManageTags: true,
        canManageRdCrm: true,
      },
      crm: {
        canViewCrm: true,
        canCreateDeals: true,
        canEditDeals: true,
        canMoveStages: true,
        canCloseDeals: true,
        canExportDeals: false,
        canDeleteDeals: false,
      },
      contacts: {
        canCreateContact: true,
        canEditContact: true,
      },
      valentina: {
        canAccessChat: true,
      },
      security: {
        canManageGlobalTemplates: false,
      },
    },
    ...overrides,
  };
}

function getEligibleStepsAndChapters(ctx) {
  const allApplicableSteps = manifest.ONBOARDING_STEPS.filter(
    (step) => policy.evaluateStepEligibility(step, ctx).eligible,
  );
  const eligibleChapters = manifest.ONBOARDING_CHAPTERS.filter(
    (ch) => ch.id !== "welcome" && allApplicableSteps.some((step) => step.chapterId === ch.id),
  );
  return { allApplicableSteps, eligibleChapters };
}

test("Bug #1: resume mode resumes from first unfinished step instead of restarting at step 1", () => {
  const ctx = makeEligibilityContext();
  const { allApplicableSteps } = getEligibleStepsAndChapters(ctx);
  const chatSteps = progression.getModuleTourSteps("chat", allApplicableSteps);
  assert.ok(chatSteps.length > 20, "Chat module should have multiple steps");

  // Operator completed first 15 steps and paused at step 16 (index 15)
  const completedStepIds = chatSteps.slice(0, 15).map((s) => s.id);
  const resumeStep = progression.resolveModuleResumeStepId({
    chapterId: "chat",
    allApplicableSteps,
    completedStepIds,
    currentStepId: chatSteps[15].id,
    mode: "resume",
  });
  assert.equal(resumeStep, chatSteps[15].id);

  // Even if currentStepId drifted to another chapter or step 0, resume jumps to first unfinished step
  const resumeAfterDrift = progression.resolveModuleResumeStepId({
    chapterId: "chat",
    allApplicableSteps,
    completedStepIds,
    currentStepId: chatSteps[0].id,
    mode: "resume",
  });
  assert.equal(resumeAfterDrift, chatSteps[15].id);

  // Explicit restart mode starts from step 1
  const restartStep = progression.resolveModuleResumeStepId({
    chapterId: "chat",
    allApplicableSteps,
    completedStepIds,
    currentStepId: chatSteps[15].id,
    mode: "restart",
  });
  assert.equal(restartStep, chatSteps[0].id);
});

test("Bug #1B & #2: clicking Retomar/Mascot after completing Chat advances to next pending module, including profile, to reach 100%", () => {
  const ctx = makeEligibilityContext();
  const { allApplicableSteps, eligibleChapters } = getEligibleStepsAndChapters(ctx);

  // Simulate finishing all Chat steps
  const chatSteps = progression.getModuleTourSteps("chat", allApplicableSteps);
  const completedAfterChat = progression.resolveAuthoritativeCompletedChapterIds({
    eligibleChapters,
    allApplicableSteps,
    completedStepIds: chatSteps.map((s) => s.id),
    serverCompletedChapterIds: ["chat"],
    status: "in_progress",
    completionPct: 35,
  });
  assert.deepEqual(completedAfterChat, ["chat"]);

  // Opening from Profile/Mascot while still standing on Chat should focus CRM (next pending), NOT restart Chat!
  const nextEntry = progression.resolveEntryChapterId({
    preferNextPending: true,
    activeViewChapterId: "chat",
    eligibleChapters,
    completedChapterIds: completedAfterChat,
  });
  assert.equal(nextEntry, "crm");

  // Now complete every sidebar module (chat, crm, tasks, contacts, wallet) -> only "profile" remains
  const sidebarChapters = eligibleChapters.filter((ch) => ch.id !== "profile");
  const welcomeSteps = allApplicableSteps
    .filter((s) => s.chapterId === "welcome" && !s.isControlStep)
    .map((s) => s.id);
  const sidebarDoneSteps = [
    ...welcomeSteps,
    ...sidebarChapters.flatMap((ch) =>
      progression.getModuleTourSteps(ch.id, allApplicableSteps).map((s) => s.id),
    ),
  ];

  const completedBeforeProfile = progression.resolveAuthoritativeCompletedChapterIds({
    eligibleChapters,
    allApplicableSteps,
    completedStepIds: sidebarDoneSteps,
    status: "in_progress",
  });
  assert.ok(!completedBeforeProfile.includes("profile"));

  // Next pending module MUST be "profile" so the operator is never stuck at ~92%
  const nextPending = progression.resolveNextPendingChapterId({
    eligibleChapters,
    completedChapterIds: completedBeforeProfile,
  });
  assert.equal(nextPending, "profile");

  // Profile module tour excludes control-only steps (finish.complete, finish.return)
  const profileSteps = progression.getModuleTourSteps("profile", allApplicableSteps);
  assert.ok(profileSteps.length > 0);
  assert.ok(profileSteps.every((s) => !s.isControlStep));

  // Completing profileSteps completes 100% of coverage -> canComplete === true!
  const allDoneSteps = [...sidebarDoneSteps, ...profileSteps.map((s) => s.id)];
  const coverage = policy.computeOnboardingCoverage(ctx, allDoneSteps);
  assert.equal(coverage.canComplete, true);
  assert.equal(coverage.completionPct, 100);
  assert.deepEqual(coverage.missingStepIds, []);

  const completedAll = progression.resolveAuthoritativeCompletedChapterIds({
    eligibleChapters,
    allApplicableSteps,
    completedStepIds: allDoneSteps,
    serverCompletedChapterIds: coverage.completedChapterIds,
    status: "in_progress",
    completionPct: coverage.completionPct,
  });
  assert.deepEqual(
    completedAll,
    eligibleChapters.map((ch) => ch.id),
  );
  assert.equal(
    progression.resolveNextPendingChapterId({
      eligibleChapters,
      completedChapterIds: completedAll,
    }),
    null,
  );
});

test("Bug #3: completed chapters derive from server state even when browser localStorage is empty", () => {
  const ctx = makeEligibilityContext();
  const { allApplicableSteps, eligibleChapters } = getEligibleStepsAndChapters(ctx);
  const tasksSteps = progression.getModuleTourSteps("tasks", allApplicableSteps);

  const completed = progression.resolveAuthoritativeCompletedChapterIds({
    eligibleChapters,
    allApplicableSteps,
    completedStepIds: tasksSteps.map((s) => s.id),
    serverCompletedChapterIds: [],
    status: "in_progress",
    completionPct: 10,
  });
  assert.deepEqual(completed, ["tasks"]);

  const stats = progression.computeModuleProgressStats(
    "tasks",
    allApplicableSteps,
    tasksSteps.map((s) => s.id),
  );
  assert.equal(stats.isCompleted, true);
  assert.equal(stats.isInProgress, false);
  assert.equal(stats.pct, 100);
});

test("Bug #4: OnboardingProvider.goToChapter jumps directly to targetStepId across chapters without falling back to step 1", async () => {
  const text = fs.readFileSync(
    new URL("../src/components/onboarding/OnboardingProvider.tsx", import.meta.url),
    "utf8",
  );
  const ast = ts.createSourceFile(
    "provider.tsx",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let expression;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "goToChapter") {
      expression = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(expression, "goToChapter callback must exist in OnboardingProvider.tsx");

  const code = ts.transpileModule(`exports.fn = ${expression.getText(ast)};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  const ctx = makeEligibilityContext();
  const { allApplicableSteps } = getEligibleStepsAndChapters(ctx);
  const targetStep = manifest.ONBOARDING_STEPS.find((s) => s.id === "crm.move");
  assert.ok(targetStep);

  const scopedChanges = [];
  const patches = [];
  const exports = {};
  const bindings = {
    setScopedChapterId: (id) => scopedChanges.push(id),
    allApplicableSteps,
    resolveModuleResumeStepId: progression.resolveModuleResumeStepId,
    progressRef: { current: { completedStepIds: [], currentStepId: "chat.layout" } },
    sendPatch: async (input) => {
      patches.push(input);
      return { ok: true };
    },
    resetExercise: () => {},
    setIsRunnerActive: () => {},
  };

  new Function("exports", ...Object.keys(bindings), code)(exports, ...Object.values(bindings));
  await exports.fn("crm", targetStep.id);

  assert.deepEqual(scopedChanges, ["crm"]);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].action, "checkpoint");
  assert.equal(patches[0].currentStepId, targetStep.id);
  assert.deepEqual(patches[0].visitedStepIds, [targetStep.id]);
  assert.equal(patches[0].completedStepIds, undefined);
});

test("Bug #4B: OnboardingControls uses goToChapter(step.chapterId, step.id) instead of stale goToStep", () => {
  const controlsSource = fs.readFileSync(
    new URL("../src/components/onboarding/OnboardingControls.tsx", import.meta.url),
    "utf8",
  );
  assert.match(controlsSource, /goToChapter\(step\.chapterId,\s*step\.id\)/);
  assert.doesNotMatch(controlsSource, /setScopedChapterId\(step\.chapterId\);\s*void goToStep/);
});
