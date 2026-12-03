import Foundation
import SQLite3

// Each JSON row includes the journal entry, its DAG and its durable outbox.
// The revision condition also protects edits that race with foreground sync.
final class PhoneDatabase {
  let root: URL
  let photos: URL
  private var db: OpaquePointer?
  private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
  init(root: URL) throws {
    self.root = root
    photos = root.appendingPathComponent("photos", isDirectory: true)
    try FileManager.default.createDirectory(at: photos, withIntermediateDirectories: true)
    #if os(iOS)
      try? FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: root.path)
      try? FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: photos.path)
    #endif
    var privateRoot = root
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try privateRoot.setResourceValues(values)
    guard
      sqlite3_open_v2(
        root.appendingPathComponent("journal.sqlite").path, &db,
        SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK
    else { throw JournalFailure("无法打开本机档案。") }
    try execute(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS journal(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL); CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY,value TEXT NOT NULL);"
    )
  }
  deinit { sqlite3_close(db) }
  private func execute(_ sql: String) throws {
    if sqlite3_exec(db, sql, nil, nil, nil) != SQLITE_OK { throw failure() }
  }
  private func failure() -> JournalFailure {
    JournalFailure("本机保存或读取失败，请检查可用空间。 " + String(cString: sqlite3_errmsg(db)))
  }
  private func statement<T>(_ sql: String, _ strings: [String], _ read: (OpaquePointer) throws -> T)
    throws -> T
  {
    var ptr: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &ptr, nil) == SQLITE_OK, let ptr = ptr else {
      throw failure()
    }
    defer { sqlite3_finalize(ptr) }
    for (i, string) in strings.enumerated() {
      guard sqlite3_bind_text(ptr, Int32(i + 1), string, -1, transient) == SQLITE_OK else {
        throw failure()
      }
    }
    return try read(ptr)
  }
  private func query(_ sql: String, _ args: [String]) throws -> [String] {
    try statement(sql, args) { stmt in
      var values: [String] = []
      while true {
        switch sqlite3_step(stmt) {
        case SQLITE_ROW:
          let text = sqlite3_column_text(stmt, 0).map { String(cString: $0) } ?? ""
          values.append(text)
        case SQLITE_DONE: return values
        default: throw failure()
        }
      }
    }
  }
  func backupPersonal() throws {
    if let name = try get("personalBackup"), FileManager.default.fileExists(atPath: root.appendingPathComponent(name).appendingPathComponent("journal.sqlite").path) { return }
    let fm = FileManager.default
    let name = "backups/before-personal-" + UUID().uuidString.lowercased()
    let dest = root.appendingPathComponent(name)
    try fm.createDirectory(at: dest, withIntermediateDirectories: true)
    var completed = false
    defer { if !completed { try? fm.removeItem(at: dest) } }
    var target: OpaquePointer?
    guard sqlite3_open(dest.appendingPathComponent("journal.sqlite").path, &target) == SQLITE_OK else { sqlite3_close(target); throw failure() }
    defer { sqlite3_close(target) }
    let targetFailure = {
      JournalFailure("本机备份失败，请检查可用空间。 " + String(cString: sqlite3_errmsg(target)))
    }
    guard let backup = sqlite3_backup_init(target, "main", db, "main") else { throw targetFailure() }
    let step = sqlite3_backup_step(backup, -1), finish = sqlite3_backup_finish(backup)
    guard step == SQLITE_DONE, finish == SQLITE_OK else { throw targetFailure() }
    try fm.copyItem(at: photos, to: dest.appendingPathComponent("photos"))
    try set("personalBackup", name)
    completed = true
  }
  func rows() throws -> [String] { try query("SELECT doc FROM journal ORDER BY rowid", []) }
  func row(_ id: String) throws -> String? {
    try query("SELECT doc FROM journal WHERE id=?", [id]).first
  }
  func set(_ key: String, _ value: String) throws {
    try statement(
      "INSERT INTO settings VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      [key, value]
    ) { if sqlite3_step($0) != SQLITE_DONE { throw failure() } }
  }
  func get(_ key: String) throws -> String? {
    try query("SELECT value FROM settings WHERE id=?", [key]).first
  }
  func bindFolder(archive: String, bookmark: String, name: String) throws {
    try execute("BEGIN IMMEDIATE")
    do {
      try set("bookmark", bookmark)
      try set("archive", archive)
      try set("folderName", name)
      try set("enabled", "true")
      try execute("COMMIT")
    } catch {
      try? execute("ROLLBACK")
      throw error
    }
  }
  func save(id: String, previous: Int, doc: String) throws {
    let sql =
      previous == 0
      ? "INSERT INTO journal(id,revision,doc) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING"
      : "UPDATE journal SET revision=?,doc=? WHERE id=? AND revision=?"
    let args = previous == 0 ? [id, "1", doc] : [String(previous + 1), doc, id, String(previous)]
    try statement(sql, args) { stmt in
      guard sqlite3_step(stmt) == SQLITE_DONE else { throw failure() }
      guard sqlite3_changes(db) == 1 else { throw JournalFailure("这条记录已更新，请重新打开后保存。") }
    }
  }
  func deleteRows(_ ids: [String]) throws {
    guard !ids.isEmpty else { return }
    try execute("BEGIN IMMEDIATE")
    do {
      for id in ids {
        try statement("DELETE FROM journal WHERE id=?", [id]) {
          if sqlite3_step($0) != SQLITE_DONE { throw failure() }
        }
      }
      try execute("COMMIT")
    } catch {
      try? execute("ROLLBACK")
      throw error
    }
  }
  func localStorageInfo() throws -> [String: Any] {
    let fm = FileManager.default
    var dbBytes = 0
    for suffix in ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm"] {
      let f = root.appendingPathComponent(suffix)
      if let attrs = try? fm.attributesOfItem(atPath: f.path), let sz = attrs[.size] as? Int {
        dbBytes += sz
      }
    }
    var photoFiles: [[String: Any]] = []
    if let items = try? fm.contentsOfDirectory(atPath: photos.path) {
      for name in items {
        guard name.range(of: "^[a-f0-9]{64}\\.(jpeg|png|webp|gif)$", options: .regularExpression) != nil else { continue }
        let f = photos.appendingPathComponent(name)
        let sz = (try? fm.attributesOfItem(atPath: f.path)[.size] as? Int) ?? 0
        let hash = String(name.prefix(64))
        photoFiles.append(["name": name, "hash": hash, "bytes": sz])
      }
    }
    return ["dbBytes": dbBytes, "photos": photoFiles]
  }
  func removePhotos(_ names: [String]) throws -> Int {
    let fm = FileManager.default
    var freed = 0
    for name in names {
      guard name.range(of: "^[a-f0-9]{64}\\.(jpeg|png|webp|gif)$", options: .regularExpression) != nil else { continue }
      let f = photos.appendingPathComponent(name)
      if fm.fileExists(atPath: f.path) {
        let sz = (try? fm.attributesOfItem(atPath: f.path)[.size] as? Int) ?? 0
        try? fm.removeItem(at: f)
        freed += sz
      }
    }
    return freed
  }
}
