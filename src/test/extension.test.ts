import * as assert from "assert";
import * as vscode from "vscode";

suite("Construct Extension", () => {
  test("extension should be present", () => {
    assert.ok(vscode.extensions.getExtension("accenture.construct"));
  });

  test("createProject command should be registered", async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes("construct.createProject"));
  });
});
