import Foundation

private func writeLine(_ object: [String: Any]) throws {
  let bytes = try JSONSerialization.data(withJSONObject: object)
  FileHandle.standardOutput.write(bytes)
  FileHandle.standardOutput.write(Data([10]))
}

// Supports both one-shot stdin requests and a newline-delimited `--session` stream so one sync pass reuses one process.
do {
  if CommandLine.arguments.contains("--session") {
    guard let initLine = readLine(strippingNewline: true),
      let initArgs = try JSONSerialization.jsonObject(with: Data(initLine.utf8)) as? [String: Any],
      let path = initArgs["folder"] as? String, let key = initArgs["code"] as? String,
      let local = initArgs["local"] as? String
    else { throw JournalFailure("目录请求不完整") }
    let dir = try SyncDirectory(root: URL(fileURLWithPath: path), code: key)
    let localRoot = URL(fileURLWithPath: local)
    try writeLine(["ok": true])
    while let line = readLine(strippingNewline: true) {
      if line.isEmpty { continue }
      do {
        guard let req = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
        else { throw JournalFailure("目录指令格式无效") }
        let value = try dir.perform(req, localRoot: localRoot, byRecord: true)
        try writeLine(["ok": true, "value": value])
      } catch {
        try writeLine(["ok": false, "error": error.localizedDescription])
      }
    }
  } else {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let args = try JSONSerialization.jsonObject(with: input) as? [String: Any],
      let path = args["folder"] as? String, let key = args["code"] as? String,
      let local = args["local"] as? String
    else { throw JournalFailure("目录请求不完整") }
    let dir = try SyncDirectory(root: URL(fileURLWithPath: path), code: key)
    let result = try dir.perform(args, localRoot: URL(fileURLWithPath: local), byRecord: true)
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
  }
} catch {
  FileHandle.standardError.write(Data(error.localizedDescription.utf8))
  exit(1)
}
