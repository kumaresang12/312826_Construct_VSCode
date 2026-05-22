import * as assert from "assert";
import * as vscode from "vscode";

suite("Canvas Extension", () => {
  test("extension should be present", () => {
    assert.ok(vscode.extensions.getExtension("accenture.canvas"));
  });

  test("createProject command should be registered", async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes("canvas.createProject"));
  });
});
