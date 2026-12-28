import SwiftUI

/// Original-language highlight offsets per corpus (`searchWordOffsets` in app.js).
typealias CorpusOffsets = [Corpus: Set<Int>]

func searchWordOffsets(_ match: SearchMatch, original: String?, lxx: String?) -> CorpusOffsets {
    var offsets: CorpusOffsets = [:]
    for corpus in Corpus.allCases {
        guard let evidence = match.editions?[corpus.rawValue] else { continue }
        let matches = corpus == .LXX ? match.lxx == lxx : match.original == original
        if matches { offsets[corpus] = Set(evidence.offsets ?? []) }
    }
    return offsets
}

struct ResultsView: View {
    @Environment(ReaderModel.self) private var model

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 10) {
            if model.showingSearch, let search = model.activeSearch {
                ForEach(Array(search.response.matches.enumerated()), id: \.offset) { index, match in
                    SearchMatchRow(index: index, match: match)
                        .id("match-\(index)")
                }
            } else {
                ForEach(model.items) { item in
                    switch item {
                    case .passage(let block): PassageView(block: block)
                    case .error(let message):
                        Text(message)
                            .font(.subheadline)
                            .foregroundStyle(Palette.error)
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .card()
                    case .empty(let message):
                        Text(message)
                            .font(.subheadline)
                            .foregroundStyle(Palette.muted)
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .card()
                    }
                }
            }
        }
    }
}

struct PassageView: View {
    @Environment(ReaderModel.self) private var model
    @Environment(NotesModel.self) private var notes
    let block: PassageBlock

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy) { model.toggleExpanded(block.id) }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.bold))
                        .rotationEffect(.degrees(block.expanded ? 90 : 0))
                        .foregroundStyle(Palette.muted)
                    Text(block.label)
                        .font(.system(.headline, design: .serif))
                        .foregroundStyle(Palette.ink)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(block.expanded ? "Expanded" : "Collapsed")
            .padding(.bottom, block.expanded ? 8 : 0)

            if block.expanded {
                if notes.activeSession != nil {
                    Button("Add passage to session") { notes.capture(block.label) }
                        .buttonStyle(.pill)
                        .padding(.bottom, 8)
                }
                ForEach(block.verses, id: \.self) { verse in
                    VerseRow(block: block, verse: verse)
                        .id(PassageBlock.rowID(block.id, verse))
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}

struct VerseRow: View {
    @Environment(ReaderModel.self) private var model
    @Environment(NotesModel.self) private var notes
    @Environment(AnnotationsModel.self) private var annotations
    @Environment(Preferences.self) private var prefs
    let block: PassageBlock
    let verse: Verse

    private var offsets: CorpusOffsets {
        var offsets: CorpusOffsets = [:]
        if let occurrence = block.occurrenceHighlights, let set = occurrence.byVerse["\(verse.chapter):\(verse.number)"] {
            offsets[occurrence.corpus] = set
        }
        if let match = block.searchMatch, match.chapter == verse.chapter, match.verse == verse.number, match.editions != nil {
            offsets = searchWordOffsets(match, original: verse.original, lxx: verse.lxx)
        }
        return offsets
    }

    private var englishHighlights: [[Int]] {
        guard let match = block.searchMatch, match.chapter == verse.chapter, match.verse == verse.number,
              let english = verse.english, english == match.text else { return [] }
        return match.englishHighlights
    }

    private var linkedRanges: [(Int, Int)] {
        guard let focus = model.focusedAlignment, let english = verse.english else { return [] }
        let key = "\(block.bookId):\(verse.chapter):\(verse.number)"
        guard focus.targetTexts[key] == english else { return [] }
        return focus.group.spans.filter { $0.ref.map(String.init).joined(separator: ":") == key }.map { ($0.start, $0.end) }
    }

    private var crossOpen: Bool {
        guard let state = model.crossReferences else { return false }
        return state.blockID == block.id && state.chapter == verse.chapter && state.verse == verse.number
    }

    var body: some View {
        let target = block.isTarget(verse)
        let highlighted = notes.isHighlighted(bookId: block.bookId, chapter: verse.chapter, verse: verse.number)
        let label = Books.verseLabel(block.bookId, verse.chapter, verse.number)
        let mark = annotations.record(block.bookId, verse.chapter, verse.number)
        let counts = model.crossReferenceCounts(for: verse, bookId: block.bookId)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                VStack(alignment: .trailing, spacing: 2) {
                    Button {
                        model.toggleCrossReferences(bookId: block.bookId, verse: verse, blockID: block.id)
                    } label: {
                        HStack(spacing: 1) {
                            Text(block.crossChapter ? "\(verse.chapter):\(verse.number)" : "\(verse.number)")
                                .font(.system(size: max(prefs.verseSize * 0.8, 10)).weight(.semibold).monospacedDigit())
                            Image(systemName: "link")
                                .font(.system(size: max(prefs.verseSize * 0.55, 8)))
                        }
                        .foregroundStyle(counts?.total == 0 ? Palette.muted.opacity(0.6) : Palette.accent)
                        .padding(.horizontal, 3)
                        .background(crossOpen ? Palette.hover : .clear, in: RoundedRectangle(cornerRadius: 4))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Cross-references for " + Books.verseLabel(block.bookId, verse.chapter, verse.number))
                    .accessibilityHint(counts.map { ReaderModel.referenceSummary($0.total, $0.bookCount) } ?? "")
                    .contextMenu {
                        if let counts { Text(ReaderModel.referenceSummary(counts.total, counts.bookCount)) }
                    }

                    if notes.activeSession != nil {
                        Button {
                            notes.capture(Books.verseLabel(block.bookId, verse.chapter, verse.number))
                        } label: {
                            Image(systemName: "plus.circle").font(.system(size: max(prefs.verseSize * 0.9, 12)))
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(Palette.accent)
                        .accessibilityLabel("Add " + Books.verseLabel(block.bookId, verse.chapter, verse.number) + " to session")
                    }

                    Button {
                        openMenu(label)
                    } label: {
                        Image(systemName: mark?.bookmarked != nil ? "star.fill" : "star")
                            .font(.system(size: max(prefs.verseSize * 0.8, 11)))
                            .foregroundStyle(mark == nil ? Palette.muted.opacity(0.6) : Palette.accent)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Highlight, bookmark or add a note to " + label +
                                        (mark?.bookmarked != nil ? ", bookmarked" : "") +
                                        (mark?.highlight.map { ", highlighted " + $0 } ?? "") +
                                        (mark?.note != nil ? ", has a note" : ""))
                }
                .frame(minWidth: block.crossChapter ? prefs.verseSize * 3.4 : prefs.verseSize * 2.4, alignment: .trailing)

                VStack(alignment: .leading, spacing: 6) {
                    Group {
                        if let english = verse.english {
                            Text(TextRendering.english(english, highlights: englishHighlights, linked: linkedRanges))
                        } else {
                            Text("Not in the NASB text.").italic().foregroundStyle(Palette.muted)
                        }
                    }
                    .font(prefs.englishFont())
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(annotations.highlight(block.bookId, verse.chapter, verse.number)
                                ?? (highlighted ? Palette.sessionHighlight : .clear))

                    if prefs.showOriginal {
                        OriginalLinesView(bookId: block.bookId, chapter: verse.chapter, verse: verse.number,
                                          original: verse.original, lxx: verse.lxx, offsets: offsets)
                    }

                    // The note's text shows only in the verse menu, so a projected or shared screen doesn't reveal it.
                    if mark?.note != nil {
                        Button("✎ Note") { openMenu(label) }
                            .font(.caption)
                            .buttonStyle(.plain)
                            .foregroundStyle(Palette.accent)
                            .accessibilityLabel("Open the note on " + label)
                    }
                }
            }
            .padding(.vertical, 4)
            .padding(.horizontal, 2)
            .background(target ? Palette.tint : .clear, in: RoundedRectangle(cornerRadius: 6))

            if crossOpen, let state = model.crossReferences {
                CrossReferencePanel(state: state)
                    .id("xref-\(state.key)")
                    .padding(.top, 6)
            }
        }
        .padding(.bottom, prefs.verseSpacing)
        .task(id: "\(block.bookId)/\(verse.chapter)") {
            if verse.crossReferenceCounts == nil && !verse.crossReferencesUnavailable {
                model.requestCrossReferenceCounts(bookId: block.bookId, chapter: verse.chapter)
            }
        }
    }

    /// A highlight can run on through later verses of the same passage.
    private func openMenu(_ label: String) {
        let later = block.verses.drop { $0 != verse }.dropFirst().map {
            (ref: AnnotationRecord.ref(block.bookId, $0.chapter, $0.number), label: Books.verseLabel(block.bookId, $0.chapter, $0.number))
        }
        annotations.menu = VerseMenuTarget(ref: AnnotationRecord.ref(block.bookId, verse.chapter, verse.number), label: label, later: later)
    }
}

struct SearchMatchRow: View {
    @Environment(ReaderModel.self) private var model
    @Environment(NotesModel.self) private var notes
    @Environment(AnnotationsModel.self) private var annotations
    @Environment(Preferences.self) private var prefs
    let index: Int
    let match: SearchMatch

    var body: some View {
        let reference = Books.name(match.bookId) + " \(match.chapter):\(match.verse)"
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Button(reference) { model.openSearchMatch(index) }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Palette.accent)
                    .disabled(model.busy)
                if notes.activeSession != nil {
                    Button {
                        notes.capture(reference)
                    } label: {
                        Image(systemName: "plus.circle")
                    }
                    .foregroundStyle(Palette.accent)
                    .accessibilityLabel("Add " + reference + " to session")
                }
                Spacer()
            }
            if let editions = match.editions {
                Text("Matches in " + editions.keys.sorted { editionOrder($0) < editionOrder($1) }.joined(separator: ", "))
                    .font(.caption)
                    .foregroundStyle(Palette.muted)
            }
            Group {
                if let text = match.text {
                    Text(TextRendering.english(text, highlights: match.englishHighlights))
                } else {
                    Text("Not in the NASB text.").italic().foregroundStyle(Palette.muted)
                }
            }
            .font(prefs.englishFont())
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
            .background(annotations.highlight(match.bookId, match.chapter, match.verse)
                        ?? (notes.isHighlighted(bookId: match.bookId, chapter: match.chapter, verse: match.verse)
                            ? Palette.sessionHighlight : .clear))
            if prefs.showOriginal {
                OriginalLinesView(bookId: match.bookId, chapter: match.chapter, verse: match.verse,
                                  original: match.original, lxx: match.lxx,
                                  offsets: searchWordOffsets(match, original: match.original, lxx: match.lxx))
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    private func editionOrder(_ key: String) -> Int {
        ["NAS95", "WLC", "LXX", "GNT"].firstIndex(of: key) ?? 9
    }
}

/// Hebrew + LXX for the Old Testament, Greek for the New Testament.
struct OriginalLinesView: View {
    let bookId: Int
    let chapter: Int
    let verse: Int
    let original: String?
    let lxx: String?
    let offsets: CorpusOffsets

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if bookId <= Books.oldTestamentCount {
                editionLabel("Hebrew")
                OriginalTextView(text: original, corpus: .WLC, bookId: bookId, chapter: chapter, verse: verse, highlights: offsets[.WLC])
                editionLabel("LXX").accessibilityLabel("Septuagint")
                OriginalTextView(text: lxx, corpus: .LXX, bookId: bookId, chapter: chapter, verse: verse, highlights: offsets[.LXX])
            } else {
                OriginalTextView(text: original, corpus: .GNT, bookId: bookId, chapter: chapter, verse: verse, highlights: offsets[.GNT])
            }
        }
        .padding(.leading, 12)
    }

    private func editionLabel(_ text: String) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .textCase(.uppercase)
            .foregroundStyle(Palette.muted)
    }
}

struct OriginalTextView: View {
    @Environment(ReaderModel.self) private var model
    @Environment(Preferences.self) private var prefs
    let text: String?
    let corpus: Corpus
    let bookId: Int
    let chapter: Int
    let verse: Int
    let highlights: Set<Int>?

    var body: some View {
        if let text {
            Group {
                if prefs.showInterlinear, let chapterData = model.cachedInterlinear(corpus, bookId, chapter),
                   let line = chapterData.verse(verse), line.text == text, !line.words.isEmpty {
                    InterlinearLineView(line: line, payload: chapterData, corpus: corpus, bookId: bookId, chapter: chapter,
                                        highlights: highlights)
                } else {
                    Text(TextRendering.original(text, corpus: corpus, bookId: bookId, chapter: chapter, verse: verse,
                                                highlights: highlights))
                        .font(prefs.originalFont(corpus))
                        .tint(Palette.ink)
                        .foregroundStyle(Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .environment(\.layoutDirection, corpus.isHebrew ? .rightToLeft : .leftToRight)
            .task(id: prefs.showInterlinear ? "\(corpus.rawValue)/\(bookId)/\(chapter)/\(prefs.interlinearMode)" : "") {
                guard prefs.showInterlinear else { return }
                model.requestInterlinear(corpus, bookId, chapter)
            }
            .onChange(of: model.cachedInterlinear(corpus, bookId, chapter)?.verse(verse)?.text) { _, value in
                if prefs.showInterlinear, value != text { model.markInterlinearMissing(corpus, bookId, chapter) }
            }
        } else {
            Text(GreekOmissions.message(corpus: corpus, bookId: bookId, chapter: chapter, verse: verse) ?? "Text unavailable.")
                .italic().font(.subheadline).foregroundStyle(Palette.muted)
        }
    }
}

/// Mirrors `greek-omissions.js`: verses the Greek edition leaves out or prints inside another verse.
enum GreekOmissions {
    static let partOf: [String: Int] = ["44:19:41": 40]
    static let absent: Set<String> = Set("""
        40:17:21 40:18:11 40:23:14 41:7:16 41:9:44 41:9:46 41:11:26 41:15:28 42:17:36 42:23:17 43:5:4 43:7:53
        43:8:1 43:8:2 43:8:3 43:8:4 43:8:5 43:8:6 43:8:7 43:8:8 43:8:9 43:8:10 43:8:11
        44:8:37 44:15:34 44:19:41 44:24:7 44:28:29 45:16:25 45:16:26 45:16:27
        """.split(whereSeparator: { $0 == " " || $0 == "\n" }).map(String.init))

    static func message(corpus: Corpus, bookId: Int, chapter: Int, verse: Int) -> String? {
        guard corpus == .GNT else { return nil }
        let ref = "\(bookId):\(chapter):\(verse)"
        if let target = partOf[ref] { return "In this Greek edition, this verse is part of verse \(target)." }
        return absent.contains(ref) ? "Not in this Greek edition." : nil
    }
}

struct InterlinearLineView: View {
    @Environment(ReaderModel.self) private var model
    @Environment(Preferences.self) private var prefs
    let line: InterlinearVerse
    let payload: InterlinearChapter
    let corpus: Corpus
    let bookId: Int
    let chapter: Int
    let highlights: Set<Int>?
    @State private var grammarTip: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(payload.english == "nas95" ? "NAS95" : "Gloss")
                .font(.caption2.weight(.semibold))
                .textCase(.uppercase)
                .foregroundStyle(Palette.muted)
                .environment(\.layoutDirection, .leftToRight)
            FlowLayout(spacing: 10, lineSpacing: 10) {
                ForEach(Array(line.words.enumerated()), id: \.offset) { index, word in
                    cell(index, word)
                }
            }
        }
    }

    private func linked(_ word: InterlinearWord) -> Bool {
        guard let focus = model.focusedAlignment else { return false }
        return word.groupIds?.contains(focus.id) ?? false
    }

    @ViewBuilder
    private func cell(_ index: Int, _ word: InterlinearWord) -> some View {
        let text = line.text as NSString
        let following = index + 1 < line.words.count ? line.words[index + 1].start : text.length
        let prefix = index == 0 && word.start > 0 ? text.substring(to: min(word.start, text.length)) : ""
        let trailing = word.end < following
            ? text.substring(with: NSRange(location: word.end, length: following - word.end)).trimmingCharacters(in: .whitespaces) : ""
        let path = WordPath(corpus: corpus, bookId: bookId, chapter: chapter, verse: line.verse, offset: word.start)
        let marked = highlights?.contains(word.start) ?? false
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 0) {
                Text(prefix)
                Button {
                    model.openWord(path, form: word.surface)
                } label: {
                    Text(word.surface)
                        .fontWeight(marked ? .bold : .regular)
                        .background(marked ? Palette.mark : .clear)
                }
                .buttonStyle(.plain)
                .accessibilityHint([word.lemma, word.grammarFull ?? word.grammar, word.english].compactMap { $0 }.joined(separator: ", "))
                Text(trailing)
            }
            .font(prefs.originalFont(corpus))
            .foregroundStyle(Palette.ink)

            Text(word.lemma ?? "—")
                .font(prefs.originalFont(corpus, size: max(prefs.verseSize * 0.9, 10)))
                .foregroundStyle(Palette.muted)
            if let grammar = word.grammar {
                Button {
                    grammarTip = word.grammarFull ?? grammar
                } label: {
                    Text(grammar).font(.system(size: max(prefs.verseSize * 0.75, 9)).monospaced())
                        .foregroundStyle(Palette.muted)
                        .underline(word.grammarFull != nil && word.grammarFull != grammar, pattern: .dot)
                }
                .buttonStyle(.plain)
                .environment(\.layoutDirection, .leftToRight)
                .popover(isPresented: Binding(get: { grammarTip == (word.grammarFull ?? grammar) && grammarTip != nil },
                                              set: { if !$0 { grammarTip = nil } })) {
                    Text(word.grammarFull ?? grammar)
                        .font(.footnote)
                        .padding(10)
                        .presentationCompactAdaptation(.popover)
                }
                .disabled(word.grammarFull == nil || word.grammarFull == grammar)
            }
            english(word)
                .font(.system(size: max(prefs.verseSize * 0.85, 10)))
                .environment(\.layoutDirection, .leftToRight)
        }
        .padding(3)
        .background(linked(word) ? Palette.linked : .clear, in: RoundedRectangle(cornerRadius: 4))
    }

    @ViewBuilder
    private func english(_ word: InterlinearWord) -> some View {
        if payload.english == "nas95" {
            let ids = (word.groupIds ?? []).filter { payload.groups?[$0]?.relation == "translation" }
            if ids.isEmpty {
                Text((word.groupIds ?? []).isEmpty ? "Unreviewed" : "No direct equivalent").italic().foregroundStyle(Palette.muted)
            } else {
                HStack(spacing: 3) {
                    ForEach(Array(ids.enumerated()), id: \.offset) { index, id in
                        if index > 0 { Text("·").foregroundStyle(Palette.muted) }
                        if let group = payload.groups?[id] {
                            let anchor = group.sources.first
                            let isAnchor = anchor?.ref == [bookId, chapter, line.verse] && anchor?.wordNum == word.wordNum
                            Button(isAnchor ? group.text : "↔") {
                                if model.focusedAlignment?.id == id {
                                    model.focusedAlignment = nil
                                } else {
                                    model.focusedAlignment = (id, group, payload.targetTexts ?? [:])
                                }
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(Palette.accent)
                            .accessibilityLabel(isAnchor ? group.text : "Shared NAS95 wording: " + group.text)
                        }
                    }
                }
            }
        } else {
            Text(word.english ?? "—").foregroundStyle(Palette.accent)
        }
    }
}

struct CrossReferencePanel: View {
    @Environment(ReaderModel.self) private var model
    @Environment(Preferences.self) private var prefs
    let state: CrossReferenceState

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Cross-references for " + Books.verseLabel(state.bookId, state.chapter, state.verse))
                    .font(.subheadline.weight(.semibold))
                if let total = state.total {
                    Text(ReaderModel.referenceSummary(total, state.counts.count)).font(.caption).foregroundStyle(Palette.muted)
                }
            }

            if !state.counts.isEmpty { chart }

            Text("Related passages").font(.footnote.weight(.semibold))
            let feedback = model.crossReferenceFeedback(state)
            if !feedback.isEmpty {
                Text(feedback).font(.caption).foregroundStyle(state.error != nil ? Palette.error : Palette.muted)
            }
            ForEach(Array(state.targets.enumerated()), id: \.offset) { _, target in
                VStack(alignment: .leading, spacing: 2) {
                    Button(Books.verseLabel(target.bookId, target.chapter, target.startVerse, target.endVerse)) {
                        model.openCrossReferenceTarget(target)
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Palette.accent)
                    .disabled(model.busy)
                    if let excerpt = target.excerpt {
                        Text(excerpt).font(prefs.englishFont(size: max(prefs.verseSize * 0.95, 11)))
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        Text("NASB excerpt unavailable.").italic().font(.caption).foregroundStyle(Palette.muted)
                    }
                }
            }
            let remaining = state.filteredTotal - state.targets.count
            if remaining > 0 && state.error == nil && !state.loading && state.total != nil {
                Button("Show \(min(remaining, state.pageSize)) more") { model.loadCrossReferences() }
                    .buttonStyle(.pill)
            }
            if state.error != nil {
                Button("Retry") { model.loadCrossReferences() }.buttonStyle(.pill)
            }
            if !state.navigation.isEmpty {
                Text(state.navigation).font(.caption).foregroundStyle(Palette.muted)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.field, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Palette.border))
    }

    private var chart: some View {
        let largest = max(state.counts.map(\.count).max() ?? 1, 1)
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Connections by book").font(.footnote.weight(.semibold))
                Spacer()
                Button("All books") { model.filterCrossReferences(nil) }
                    .buttonStyle(.pill(selected: state.bookFilter == nil))
                    .font(.caption)
            }
            ForEach([true, false], id: \.self) { old in
                let group = state.counts.filter { ($0.bookId <= Books.oldTestamentCount) == old }
                if !group.isEmpty {
                    Text(old ? "Old Testament" : "New Testament").font(.caption2.weight(.semibold)).foregroundStyle(Palette.muted)
                    ForEach(group, id: \.bookId) { item in
                        Button {
                            model.filterCrossReferences(item.bookId)
                        } label: {
                            HStack(spacing: 6) {
                                Text(Books.name(item.bookId)).font(.caption).frame(width: 110, alignment: .leading)
                                GeometryReader { geo in
                                    Capsule().fill(Palette.accent.opacity(0.7))
                                        .frame(width: max(3, geo.size.width * CGFloat(item.count) / CGFloat(largest)))
                                }
                                .frame(height: 8)
                                Text("\(item.count)").font(.caption.monospacedDigit()).frame(minWidth: 24, alignment: .trailing)
                            }
                            .padding(.vertical, 2)
                            .padding(.horizontal, 4)
                            .background(state.bookFilter == item.bookId ? Palette.hover : .clear, in: RoundedRectangle(cornerRadius: 4))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Books.name(item.bookId) + ", " + ReaderModel.referenceCount(item.count))
                        .accessibilityAddTraits(state.bookFilter == item.bookId ? .isSelected : [])
                    }
                }
            }
        }
    }
}
