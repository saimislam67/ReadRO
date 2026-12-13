const readline = require("node:readline");
const { createInterface } = require("node:readline/promises");

function assertInteractive(input, output) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("Run this command from an interactive terminal.");
  }
}

async function promptLine(question, { input = process.stdin, output = process.stdout } = {}) {
  assertInteractive(input, output);
  const interfaceInstance = createInterface({ input, output, terminal: true });
  try {
    return await interfaceInstance.question(question);
  } catch {
    throw new Error("Could not read interactive input.");
  } finally {
    interfaceInstance.close();
  }
}

function promptSecret(question, { input = process.stdin, output = process.stdout } = {}) {
  assertInteractive(input, output);
  return new Promise((resolve, reject) => {
    let value = "";
    let settled = false;
    const wasRaw = Boolean(input.isRaw);

    const finish = (error) => {
      if (settled) return;
      settled = true;
      input.removeListener("keypress", onKeypress);
      try {
        input.setRawMode(wasRaw);
      } catch {
        error = error || new Error("Could not restore terminal input mode.");
      }
      output.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    const onKeypress = (character, key = {}) => {
      if (key.ctrl && key.name === "c") {
        finish(new Error("Interactive input cancelled."));
      } else if (key.name === "return" || key.name === "enter") {
        finish();
      } else if (key.name === "backspace") {
        value = Array.from(value).slice(0, -1).join("");
      } else if (key.ctrl && key.name === "u") {
        value = "";
      } else if (!key.ctrl && !key.meta && typeof character === "string") {
        value += character;
      }
    };

    try {
      readline.emitKeypressEvents(input);
      input.setRawMode(true);
      input.resume();
      input.on("keypress", onKeypress);
      output.write(question);
    } catch {
      finish(new Error("Could not read hidden terminal input."));
    }
  });
}

module.exports = { promptLine, promptSecret };
