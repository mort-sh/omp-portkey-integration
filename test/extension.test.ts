import { describe, expect, test } from "bun:test";
import portkeyExtension from "../src/extension";

describe("portkeyExtension", () => {
	test("default export is a function", () => {
		expect(typeof portkeyExtension).toBe("function");
	});
});
