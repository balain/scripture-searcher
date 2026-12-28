import Foundation
import Security

struct NoteReference: Codable, Hashable {
    var bookId: Int
    var label: String
    var spans: [VerseSpan]
}

struct NoteEntry: Codable, Hashable, Identifiable {
    var id: String
    var revision: Int
    var source: String
    var text: String
    var highlight: Bool
    var references: [NoteReference]
}

struct NoteSession: Codable, Hashable, Identifiable {
    var id: String
    var revision: Int
    var date: String
    var type: String
    var title: String
    var teacher: String
    var entries: [NoteEntry]

    enum CodingKeys: String, CodingKey { case id, revision, date, type, title, teacher, entries }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        revision = try c.decode(Int.self, forKey: .revision)
        date = try c.decode(String.self, forKey: .date)
        type = try c.decode(String.self, forKey: .type)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        teacher = try c.decodeIfPresent(String.self, forKey: .teacher) ?? ""
        entries = try c.decodeIfPresent([NoteEntry].self, forKey: .entries) ?? []
    }
}

enum NotesView: Equatable { case unconfigured, unlock, archive, sessionForm, session }

struct NotesRequestError: LocalizedError {
    let message: String
    let status: Int?
    var errorDescription: String? { message }
}

/// Keychain storage for the notes access key.
enum KeyStore {
    private static let service = "org.scripturereader.notes-key"

    static func load() -> String {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }

    static func save(_ value: String) {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        SecItemDelete(base as CFDictionary)
        guard !value.isEmpty else { return }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
}

/// Port of session-notes.js: a server-backed archive of class/sermon sessions with autosaving entries.
@MainActor @Observable
final class NotesModel {
    static let sessionTypes: [(String, String)] = [
        ("sunday-am-class", "Sunday AM Bible Class"),
        ("sunday-am-sermon", "Sunday AM Sermon"),
        ("sunday-pm-class", "Sunday PM Bible Class"),
        ("wednesday-pm-class", "Wed PM Bible Class"),
    ]
    static func typeLabel(_ type: String) -> String { sessionTypes.first { $0.0 == type }?.1 ?? type }

    private let activeKey = "scripture-reader-active-notes"
    private let reader: ReaderModel

    var open = false
    var view: NotesView?
    var status = ""
    var statusIsError = false
    var sessions: [NoteSession] = []
    var loaded = false
    var working = false
    var activeId: String {
        didSet { UserDefaults.standard.set(activeId, forKey: activeKey) }
    }
    private var key = KeyStore.load()

    // Archive filters
    var query = ""
    var filterType = ""
    var from: Date?
    var through: Date?

    // Session form
    var formId = ""
    var formRevision = 0
    var formType = "sunday-am-class"
    var formDate = Date()
    var formTitle = ""
    var formTeacher = ""

    // Entry composer
    struct Draft { var id = UUID().uuidString.lowercased(); var revision = 0; var version = 0; var dirty = false }
    var draft = Draft()
    var source = "personal"
    var referencesText = ""
    var noteText = ""
    var highlight = false
    var saveStatus = ""
    var saveStatusIsError = false
    var recoveryVisible = false
    var copyVisible = false
    var entryHeading = "New entry"
    var nextLabel = "Save entry"
    var composerFocusToken = 0
    var composerDisabled = false
    private var saveTimer: Task<Void, Never>?
    private var entryRequest: Task<Bool, Never>?
    private var deletingEntryId: String?

    init(reader: ReaderModel) {
        self.reader = reader
        activeId = UserDefaults.standard.string(forKey: activeKey) ?? ""
    }

    var activeSession: NoteSession? { sessions.first { $0.id == activeId } }
    var capturing: Bool { activeSession != nil && view != .sessionForm }

    static func label(_ session: NoteSession) -> String { session.title.isEmpty ? typeLabel(session.type) : session.title }

    static let dateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeZone = TimeZone(identifier: "UTC")
        return f
    }()

    private static let isoDate: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func displayDate(_ session: NoteSession) -> String {
        isoDate.date(from: session.date).map { dateFormatter.string(from: $0) } ?? session.date
    }

    // MARK: Networking

    private func request<T: Decodable>(_ type: T.Type, _ suffix: String = "", body: [String: Any]? = nil,
                                       method: String? = nil) async throws -> T {
        let data: Data
        let code: Int
        do {
            (data, code) = try await reader.api.data(
                "api/session-notes" + suffix, method: method ?? (body == nil ? "GET" : "PUT"),
                body: try body.map { try JSONSerialization.data(withJSONObject: $0) },
                headers: ["Authorization": "Bearer " + key].merging(body == nil ? [:] : ["Content-Type": "application/json"]) { a, _ in a },
                timeout: 8)
        } catch {
            throw NotesRequestError(message: "Could not reach the notes server. Try again.", status: nil)
        }
        guard (200..<300).contains(code) else {
            let message = (try? JSONDecoder().decode(APIErrorBody.self, from: data))?.error
            throw NotesRequestError(message: message ?? "Could not access session notes. Try again.", status: code)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private struct SessionList: Decodable { var sessions: [NoteSession] }
    private struct EntryList: Decodable { var entries: [NoteEntry] }

    private func setStatus(_ message: String = "", error: Bool = false) {
        status = message
        statusIsError = error
    }

    private func show(_ next: NotesView?) {
        view = next
        setStatus()
    }

    func work(_ action: @escaping () async throws -> Void) {
        guard !working else { return }
        working = true
        Task {
            defer { working = false }
            do {
                try await action()
            } catch {
                setStatus(error.localizedDescription, error: true)
            }
        }
    }

    // MARK: Panel

    func toggle() {
        if open {
            open = false
            Task { _ = await flushEntry() }
            return
        }
        setOpen(true)
    }

    func setOpen(_ value: Bool) {
        open = value
        guard value else {
            Task { _ = await flushEntry() }
            return
        }
        switch view {
        case nil: work { try await self.refresh(restore: true) }
        case .session: work { try await self.refreshCurrent() }
        case .archive: work { try await self.refresh() }
        default: break
        }
    }

    func becameActive() {
        guard open, loaded else { return }
        if view == .archive { work { try await self.refresh() } }
        if view == .session { work { try await self.refreshCurrent() } }
    }

    func unlock(_ value: String) {
        work {
            self.key = value.trimmingCharacters(in: .whitespaces)
            try await self.refresh(restore: true)
            KeyStore.save(self.key)
        }
    }

    func refresh(restore: Bool = false) async throws {
        setStatus("Loading sessions…")
        do {
            sessions = try await request(SessionList.self).sessions
            loaded = true
            if restore && activeSession != nil {
                activate(activeId)
            } else {
                show(.archive)
            }
        } catch let error as NotesRequestError {
            if error.status == 401 {
                let hadKey = !key.isEmpty
                key = ""
                KeyStore.save("")
                show(.unlock)
                if !hadKey { return }
            } else if error.status == 503 {
                show(.unconfigured)
            } else if !loaded {
                show(.unlock)
            }
            throw error
        }
    }

    private func refreshCurrent() async throws {
        guard !draft.dirty, entryRequest == nil else { return }
        let id = draft.id
        let version = draft.version
        let fresh = try await request(SessionList.self).sessions
        guard draft.id == id, !draft.dirty, draft.version == version else { return }
        sessions = fresh
        setStatus()
    }

    // MARK: Archive

    var filteredSessions: [NoteSession] {
        let search = query.trimmingCharacters(in: .whitespaces).lowercased()
        // A name alone, such as "John" or "James", is more likely a teacher or a word than a chapter.
        let scripture = search.contains(where: \.isNumber) ? try? ReferenceParser.parse(search) : nil
        let fromText = from.map { Self.isoDate.string(from: $0) }
        let throughText = through.map { Self.isoDate.string(from: $0) }
        return sessions.filter { session in
            if !filterType.isEmpty && session.type != filterType { return false }
            if let fromText, session.date < fromText { return false }
            if let throughText, session.date > throughText { return false }
            guard !search.isEmpty else { return true }
            let details = [session.title, Self.typeLabel(session.type), session.teacher] +
                session.entries.flatMap { [$0.text] + $0.references.map(\.label) }
            if details.contains(where: { $0.lowercased().contains(search) }) { return true }
            guard let scripture else { return false }
            return session.entries.contains { $0.references.contains {
                ReferenceParser.overlaps((scripture.bookId, scripture.spans), ($0.bookId, $0.spans)) } }
        }
    }

    func activate(_ id: String) {
        activeId = id
        resetEntry()
        show(.session)
    }

    func endCapture() {
        work {
            guard await self.flushEntry() else {
                self.setOpen(true)
                return
            }
            self.activeId = ""
            self.show(.archive)
        }
    }

    func back() {
        work {
            guard await self.flushEntry() else { return }
            self.resetEntry()
            self.show(.archive)
            try await self.refresh()
        }
    }

    // MARK: Session form

    func startSessionForm(_ session: NoteSession? = nil) {
        let now = Date()
        let calendar = Calendar.current
        let defaultType = calendar.component(.weekday, from: now) == 4 ? "wednesday-pm-class"
            : calendar.component(.hour, from: now) >= 12 ? "sunday-pm-class" : "sunday-am-class"
        formId = session?.id ?? UUID().uuidString.lowercased()
        formRevision = session?.revision ?? 0
        formType = session?.type ?? defaultType
        if let session, let date = Self.isoDate.date(from: session.date) {
            formDate = date
        } else {
            // Local calendar day expressed as a UTC date, like the web form's default.
            let parts = calendar.dateComponents([.year, .month, .day], from: now)
            formDate = Self.isoDate.date(from: String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)) ?? now
        }
        formTitle = session?.title ?? ""
        formTeacher = session?.teacher ?? ""
        show(.sessionForm)
    }

    func editSession() {
        work {
            if await self.flushEntry(), let session = self.activeSession { self.startSessionForm(session) }
        }
    }

    func cancelSessionForm() {
        guard !working else { return }
        show(formRevision > 0 ? .session : .archive)
    }

    func saveSessionForm() {
        work {
            self.setStatus("Saving session…")
            let body: [String: Any] = [
                "type": self.formType, "date": Self.isoDate.string(from: self.formDate),
                "title": self.formTitle, "teacher": self.formTeacher, "revision": self.formRevision,
            ]
            struct Saved: Decodable { var id: String; var revision: Int; var date: String; var type: String; var title: String; var teacher: String }
            let saved = try await self.request(Saved.self, "/" + self.formId, body: body)
            if let index = self.sessions.firstIndex(where: { $0.id == saved.id }) {
                self.sessions[index].revision = saved.revision
                self.sessions[index].date = saved.date
                self.sessions[index].type = saved.type
                self.sessions[index].title = saved.title
                self.sessions[index].teacher = saved.teacher
            } else {
                let json: [String: Any] = ["id": saved.id, "revision": saved.revision, "date": saved.date, "type": saved.type,
                                           "title": saved.title, "teacher": saved.teacher, "entries": [Any]()]
                let session = try JSONDecoder().decode(NoteSession.self, from: JSONSerialization.data(withJSONObject: json))
                self.sessions.insert(session, at: 0)
            }
            self.sessions.sort { $0.date > $1.date }
            self.activate(saved.id)
        }
    }

    // MARK: Entries

    func resetEntry(_ entry: NoteEntry? = nil) {
        saveTimer?.cancel()
        draft = Draft(id: entry?.id ?? UUID().uuidString.lowercased(), revision: entry?.revision ?? 0)
        source = entry?.source ?? "personal"
        referencesText = entry?.references.map(\.label).joined(separator: "; ") ?? ""
        noteText = entry?.text ?? ""
        highlight = entry?.highlight ?? false
        recoveryVisible = false
        entryHeading = entry == nil ? "New entry" : "Edit entry"
        nextLabel = "Save entry"
        saveStatus = ""
        saveStatusIsError = false
    }

    /// Called whenever the composer changes; saves 600 ms after the last edit.
    func scheduleSave() {
        draft.version += 1
        draft.dirty = true
        saveStatus = "Unsaved changes"
        saveStatusIsError = false
        saveTimer?.cancel()
        saveTimer = Task {
            try? await Task.sleep(for: .milliseconds(600))
            if !Task.isCancelled { _ = await flushEntry() }
        }
    }

    private func entryValues() throws -> [String: Any] {
        var seen: [String: ParsedReference] = [:]
        var order: [String] = []
        for value in ReferenceParser.split(referencesText) {
            let reference = try ReferenceParser.parse(value)
            if seen[reference.label] == nil { order.append(reference.label) }
            seen[reference.label] = reference
        }
        let references = order.map { seen[$0]! }
        if references.count > 20 { throw ReferenceError(message: "Use up to 20 Scripture references per entry.") }
        if highlight && references.isEmpty { throw ReferenceError(message: "Enter a reference to highlight verses.") }
        let encoded = try references.map { reference -> Any in
            let note = NoteReference(bookId: reference.bookId, label: reference.label, spans: reference.spans)
            return try JSONSerialization.jsonObject(with: JSONEncoder().encode(note))
        }
        return ["source": source, "references": encoded, "text": noteText.trimmingCharacters(in: .whitespacesAndNewlines),
                "highlight": highlight]
    }

    private func saveError(_ message: String, conflict: Bool = false) {
        saveStatus = message
        saveStatusIsError = true
        recoveryVisible = true
        copyVisible = conflict
    }

    @discardableResult
    func flushEntry() async -> Bool {
        saveTimer?.cancel()
        while draft.dirty || entryRequest != nil {
            if let pending = entryRequest {
                if await !pending.value { return false }
                continue
            }
            if draft.id == deletingEntryId { return false }
            guard let session = activeSession else { return false }
            var values: [String: Any]
            do {
                values = try entryValues()
                if (values["text"] as! String).isEmpty && (values["references"] as! [Any]).isEmpty {
                    if draft.revision > 0 { throw ReferenceError(message: "Enter a note or a reference before saving.") }
                    draft.dirty = false
                    saveStatus = ""
                    recoveryVisible = false
                    return true
                }
            } catch {
                saveError(error.localizedDescription)
                return false
            }
            let id = draft.id, version = draft.version, sessionId = session.id
            values["revision"] = draft.revision
            saveStatus = "Saving…"
            saveStatusIsError = false
            let task = Task { () -> Bool in
                defer { entryRequest = nil }
                do {
                    let saved = try await request(NoteEntry.self, "/" + sessionId + "/entries/" + id, body: values)
                    if draft.id == id {
                        draft.revision = saved.revision
                        draft.dirty = draft.version != version
                    }
                    if let s = sessions.firstIndex(where: { $0.id == sessionId }) {
                        if let e = sessions[s].entries.firstIndex(where: { $0.id == id }) {
                            sessions[s].entries[e] = saved
                        } else {
                            sessions[s].entries.append(saved)
                        }
                    }
                    recoveryVisible = false
                    nextLabel = "Done"
                    saveStatus = draft.dirty ? "Unsaved changes" : "Saved to server"
                    return true
                } catch {
                    saveError(error.localizedDescription, conflict: (error as? NotesRequestError)?.status == 409)
                    return false
                }
            }
            entryRequest = task
            if await !task.value { return false }
        }
        return true
    }

    func submitEntry() {
        work {
            guard await self.flushEntry() else { return }
            self.resetEntry()
            self.composerFocusToken += 1
        }
    }

    func saveAsNew() {
        work {
            if let pending = self.entryRequest { _ = await pending.value }
            self.draft.id = UUID().uuidString.lowercased()
            self.draft.revision = 0
            self.draft.dirty = true
            await self.flushEntry()
        }
    }

    func discardEdit() {
        work {
            if let pending = self.entryRequest { _ = await pending.value }
            self.resetEntry()
        }
    }

    func edit(_ entry: NoteEntry) {
        work {
            guard await self.flushEntry() else { return }
            self.resetEntry(entry)
            self.composerFocusToken += 1
        }
    }

    func move(_ entry: NoteEntry, up: Bool) {
        work {
            guard await self.flushEntry(), let session = self.activeSession,
                  let index = session.entries.firstIndex(where: { $0.id == entry.id }) else { return }
            let direction = up ? -1 : 1
            guard let adjacent = session.entries[safe: index + direction] else { return }
            self.setStatus("Moving entry…")
            let result = try await self.request(EntryList.self, "/" + session.id + "/entries/" + entry.id + "/position",
                                                body: ["adjacentId": adjacent.id, "direction": direction])
            if let s = self.sessions.firstIndex(where: { $0.id == session.id }) { self.sessions[s].entries = result.entries }
            let position = (result.entries.firstIndex { $0.id == entry.id } ?? 0) + 1
            self.setStatus("Entry moved to \(position) of \(result.entries.count).")
        }
    }

    func delete(_ entry: NoteEntry) {
        work {
            let deletingDraft = self.draft.id == entry.id
            self.composerDisabled = true
            defer {
                self.composerDisabled = false
                self.deletingEntryId = nil
                if deletingDraft && self.draft.dirty { self.scheduleSave() }
            }
            if deletingDraft {
                self.deletingEntryId = entry.id
                self.saveTimer?.cancel()
                if let pending = self.entryRequest { _ = await pending.value }
            } else if await !self.flushEntry() {
                return
            }
            guard let session = self.activeSession,
                  let current = session.entries.first(where: { $0.id == entry.id }) else { return }
            self.setStatus("Deleting entry…")
            struct Deleted: Decodable { var id: String }
            _ = try await self.request(Deleted.self, "/" + session.id + "/entries/" + entry.id,
                                       body: ["revision": current.revision], method: "DELETE")
            if let s = self.sessions.firstIndex(where: { $0.id == session.id }) {
                self.sessions[s].entries.removeAll { $0.id == entry.id }
            }
            if self.draft.id == entry.id { self.resetEntry() }
            self.setStatus("Entry deleted.")
        }
    }

    /// The "+" and "Add passage to session" buttons in the reader.
    func capture(_ reference: String) {
        guard activeSession != nil else { return }
        work {
            self.setOpen(true)
            guard await self.flushEntry() else { return }
            if self.view != .session { self.show(.session) }
            self.resetEntry()
            self.referencesText = reference
            self.draft.dirty = true
            self.composerFocusToken += 1
            await self.flushEntry()
        }
    }

    func openPassage(_ label: String) {
        reader.openHistory(label)
    }

    // MARK: Reader highlighting

    func isHighlighted(bookId: Int, chapter: Int, verse: Int) -> Bool {
        guard capturing, let session = activeSession else { return false }
        let reference = (bookId, [VerseSpan(startChapter: chapter, start: verse, endChapter: chapter, end: verse)])
        return session.entries.contains { entry in
            entry.highlight && entry.references.contains { ReferenceParser.overlaps(reference, ($0.bookId, $0.spans)) }
        }
    }
}
