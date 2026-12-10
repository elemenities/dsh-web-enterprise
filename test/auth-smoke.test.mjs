// test/auth-smoke.test.mjs
import { test } from "node:test";
import assert from "node:assert";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

test("scrypt password hashing round-trips", async () => {
	const password = "test-password-123";
	const salt = randomBytes(16);
	const hash = await scryptAsync(password, salt, 64);
	const verify = await scryptAsync(password, salt, 64);
	assert.ok(timingSafeEqual(hash, verify));
});

test("scrypt rejects wrong password", async () => {
	const salt = randomBytes(16);
	const hash = await scryptAsync("correct", salt, 64);
	const verify = await scryptAsync("wrong", salt, 64);
	assert.ok(!timingSafeEqual(hash, verify));
});

test("session token format", () => {
	const token = randomBytes(32).toString("hex");
	assert.strictEqual(token.length, 64);
	assert.match(token, /^[a-f0-9]+$/);
});
