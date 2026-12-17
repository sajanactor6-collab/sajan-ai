const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user cannot read or write any SAJAN AI collection", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("chat_sessions").get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Unauth",
      darkMode: true,
      rewardCredits: 0,
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("Owner can create and partially update UserProfile; shadow/ghost fields and cross-user access fail", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 5000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      email: "alice@example.com",
      darkMode: true,
      rewardCredits: 3,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Partial update allowed fields
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      darkMode: false,
      rewardCredits: 5,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject ghost field
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject immutable createdAt mutation
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Cross-user read/write denied
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).update({ displayName: "Hacked", updatedAt: new Date(Date.now() - 500) }));
});

test("Owner can create/update/list chat sessions and append messages; cross-user and orphan messages fail", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 2000);

  const sessionRef = aliceDb.collection("users").doc(ALICE_UID).collection("chat_sessions").doc("sess_1");
  await assertSucceeds(
    sessionRef.set({
      userId: ALICE_UID,
      title: "Quantum Physics Help",
      preview: "Explain wave-particle duality",
      messageCount: 1,
      createdAt: now,
      updatedAt: now,
    })
  );

  await assertSucceeds(
    sessionRef.collection("messages").doc("msg_1").set({
      userId: ALICE_UID,
      role: "user",
      text: "Explain wave-particle duality",
      createdAt: now,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("chat_sessions").get()
  );

  await assertSucceeds(
    sessionRef.collection("messages").orderBy("createdAt").get()
  );

  // Reject message to non-existent session
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("chat_sessions").doc("missing_sess").collection("messages").doc("msg_x").set({
      userId: ALICE_UID,
      role: "user",
      text: "Orphan",
      createdAt: now,
    })
  );

  // Reject extra @DocumentId 'id' field
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("chat_sessions").doc("sess_2").set({
      id: "sess_2",
      userId: ALICE_UID,
      title: "Bad Session",
      preview: "Should fail",
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Owner can rename chat session
  await assertSucceeds(
    sessionRef.update({
      title: "Renamed Quantum Session",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject changing immutable owner userId on session update
  await assertFails(
    sessionRef.update({
      userId: BOB_UID,
      title: "Hijacked",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Cross-user list & get denied
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("chat_sessions").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("chat_sessions").doc("sess_1").collection("messages").get());
});

test("Owner can save, favorite, and delete creations (caption, bio, homework); tamper or cross-user update fails", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 2000);

  const captionRef = aliceDb.collection("users").doc(ALICE_UID).collection("saved_creations").doc("cr_1");
  await assertSucceeds(
    captionRef.set({
      userId: ALICE_UID,
      toolType: "caption",
      title: "Instagram • Attitude",
      promptSummary: "Sunset rooftop vibe",
      content: "Chasing neon horizons ✨",
      platform: "Instagram",
      category: "Attitude",
      tags: ["#NeonVibes", "#Skyline"],
      favorite: false,
      charCount: 24,
      autoSaved: true,
      createdAt: now,
    })
  );

  // Owner can toggle favorite
  await assertSucceeds(
    captionRef.update({
      favorite: true,
    })
  );

  // Reject modifying immutable content or toolType during update
  await assertFails(
    captionRef.update({
      favorite: false,
      content: "Tampered",
    })
  );

  // Cross-user favorite update denied
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("saved_creations").doc("cr_1").update({
      favorite: false,
    })
  );

  // Structured homework history record succeeds
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("saved_creations").doc("cr_hw_1").set({
      userId: ALICE_UID,
      toolType: "homework",
      title: "Mathematics • Step-by-Step Solver",
      promptSummary: "Solve 2x + 4 = 10",
      content: "x = 3",
      platform: "Step-by-Step Solver",
      category: "Mathematics",
      favorite: false,
      autoSaved: true,
      conceptOverview: "Linear equations isolate x.",
      steps: ["Subtract 4 from both sides: 2x = 6", "Divide by 2: x = 3"],
      finalAnswer: "x = 3",
      simpleExplanation: "Isolate x step by step.",
      studyTip: "Check by plugging back in.",
      createdAt: now,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("saved_creations").get()
  );

  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("saved_creations").doc("cr_bad_type").set({
      userId: ALICE_UID,
      toolType: "admin_override",
      title: "Bad",
      promptSummary: "Bad",
      content: "Bad",
      createdAt: now,
    })
  );

  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("saved_creations").doc("cr_future").set({
      userId: ALICE_UID,
      toolType: "bio",
      title: "Future",
      promptSummary: "Test",
      content: "Test",
      createdAt: new Date(Date.now() + 60000),
    })
  );
});
