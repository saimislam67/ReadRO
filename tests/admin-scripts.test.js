const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createAdmin, BCRYPT_ROUNDS } = require("../scripts/create-admin");
const { removePlaceholderAdmin, PLACEHOLDER_USERNAME, CONFIRMATION_TEXT } = require("../scripts/remove-placeholder-admin");
const { promptSecret } = require("../scripts/admin-prompts");

function fakeAdminDb({ existing = null } = {}) {
  const inserted = [];
  const deleted = [];
  const db = {
    from(table) {
      assert.equal(table, "admins");
      const filters = {};
      let deleting = false;
      const query = {
        select() { return this; },
        eq(column, value) { filters[column] = value; return this; },
        delete() { deleting = true; return this; },
        async maybeSingle() {
          if (deleting) {
            deleted.push({ ...filters });
            return { data: filters.username === PLACEHOLDER_USERNAME ? { id: filters.id } : null, error: null };
          }
          return { data: filters.username === existing?.username ? { id: existing.id } : null, error: null };
        },
        async insert(record) {
          inserted.push(record);
          return { error: null };
        }
      };
      return query;
    }
  };
  return { db, inserted, deleted };
}

test("admin creation prompts for credentials and inserts only a bcrypt hash", async () => {
  const { db, inserted } = fakeAdminDb();
  const password = "readro-test-password-2026";
  const prompts = [];
  const hashes = [];
  const result = await createAdmin({
    db,
    askUsername: async (prompt) => { prompts.push(prompt); return "  real-admin  "; },
    askSecret: async (prompt) => {
      prompts.push(prompt);
      return prompt.startsWith("Confirm") ? password : password;
    },
    bcryptImpl: {
      hash: async (value, rounds) => {
        hashes.push({ value, rounds });
        return "bcrypt-hash-only";
      }
    }
  });

  assert.equal(result.username, "real-admin");
  assert.deepEqual(prompts, ["Admin username: ", "Admin password: ", "Confirm admin password: "]);
  assert.deepEqual(hashes, [{ value: password, rounds: BCRYPT_ROUNDS }]);
  assert.deepEqual(inserted, [{ username: "real-admin", password_hash: "bcrypt-hash-only" }]);
  assert.doesNotMatch(JSON.stringify(inserted), new RegExp(password));
});

test("duplicate usernames are rejected without hashing or modifying the existing account", async () => {
  const { db, inserted } = fakeAdminDb({ existing: { id: "existing-id", username: "real-admin" } });
  let secretPromptCount = 0;
  await assert.rejects(createAdmin({
    db,
    askUsername: async () => "real-admin",
    askSecret: async () => { secretPromptCount++; return "never-used-password"; },
    bcryptImpl: { hash: async () => { throw new Error("Must not hash a duplicate account."); } }
  }), /already exists/);
  assert.equal(secretPromptCount, 0);
  assert.deepEqual(inserted, []);
});

test("placeholder usernames, mismatched passwords, and weak passwords are rejected", async () => {
  const { db, inserted } = fakeAdminDb();
  await assert.rejects(createAdmin({ db, askUsername: async () => "your_username" }), /reserved placeholder/);
  await assert.rejects(createAdmin({
    db,
    askUsername: async () => "real-admin",
    askSecret: async (prompt) => prompt.startsWith("Confirm") ? "different-password" : "readro-test-password"
  }), /do not match/);
  await assert.rejects(createAdmin({
    db,
    askUsername: async () => "real-admin",
    askSecret: async () => "short"
  }), /at least 12 characters/);
  assert.deepEqual(inserted, []);
});

test("hidden password prompt never echoes typed characters", async () => {
  const input = new EventEmitter();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (mode) => { input.isRaw = mode; };
  input.resume = () => {};
  const output = {
    isTTY: true,
    text: "",
    write(value) { this.text += value; }
  };
  const password = "private-password";
  const resultPromise = promptSecret("Admin password: ", { input, output });
  for (const character of password) {
    input.emit("keypress", character, { name: character });
  }
  input.emit("keypress", "\r", { name: "return" });

  assert.equal(await resultPromise, password);
  assert.equal(output.text, "Admin password: \n");
  assert.equal(input.isRaw, false);
  assert.doesNotMatch(output.text, new RegExp(password));
});

test("placeholder removal requires exact confirmation and targets only YOUR_USERNAME", async () => {
  const { db, deleted } = fakeAdminDb({ existing: { id: "placeholder-id", username: PLACEHOLDER_USERNAME } });
  let promptText;
  const result = await removePlaceholderAdmin({
    db,
    askConfirmation: async (prompt) => {
      promptText = prompt;
      return CONFIRMATION_TEXT;
    }
  });
  assert.equal(result.removed, true);
  assert.match(promptText, /DELETE YOUR_USERNAME/);
  assert.deepEqual(deleted, [{ id: "placeholder-id", username: PLACEHOLDER_USERNAME }]);
});

test("placeholder removal makes no change when confirmation does not match", async () => {
  const { db, deleted } = fakeAdminDb({ existing: { id: "placeholder-id", username: PLACEHOLDER_USERNAME } });
  const result = await removePlaceholderAdmin({ db, askConfirmation: async () => "no" });
  assert.equal(result.removed, false);
  assert.deepEqual(deleted, []);
});
