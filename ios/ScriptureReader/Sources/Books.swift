import SwiftUI

/// One canonical book. `id` matches `book_meta.id` in the server database (Genesis = 1).
struct Book: Identifiable, Hashable {
    let id: Int
    let code: String
    let name: String
    let chapters: Int
    let aliases: [String]
    let shortLabel: String

    var isOldTestament: Bool { id <= Books.oldTestamentCount }
    var category: BookCategory { BookCategory.forBook(id) }
}

enum Books {
    static let oldTestamentCount = 39

    private static let raw: [(String, String, Int, String)] = [
        ("GEN", "Genesis", 50, "ge gn"), ("EXO", "Exodus", 40, "ex exod"),
        ("LEV", "Leviticus", 27, "lv"), ("NUM", "Numbers", 36, "nu nm nb"),
        ("DEU", "Deuteronomy", 34, "deut dt"), ("JOS", "Joshua", 24, "josh"),
        ("JDG", "Judges", 21, "judg jgs"), ("RUT", "Ruth", 4, "ru"),
        ("1SA", "1 Samuel", 31, "1sam 1sm"), ("2SA", "2 Samuel", 24, "2sam 2sm"),
        ("1KI", "1 Kings", 22, "1kgs 1kg 1k"), ("2KI", "2 Kings", 25, "2kgs 2kg 2k"),
        ("1CH", "1 Chronicles", 29, "1chr 1chron"), ("2CH", "2 Chronicles", 36, "2chr 2chron"),
        ("EZR", "Ezra", 10, "ezr"), ("NEH", "Nehemiah", 13, "ne"),
        ("EST", "Esther", 10, "esth"), ("JOB", "Job", 42, "jb"),
        ("PSA", "Psalms", 150, "ps pss psalm"), ("PRO", "Proverbs", 31, "pr prov prv"),
        ("ECC", "Ecclesiastes", 12, "ec eccl qoh qoheleth"), ("SNG", "Song of Solomon", 8, "song songs sos cant canticles songofsongs"),
        ("ISA", "Isaiah", 66, "is"), ("JER", "Jeremiah", 52, "je jr"),
        ("LAM", "Lamentations", 5, "la"), ("EZK", "Ezekiel", 48, "ez ezek"),
        ("DAN", "Daniel", 12, "da dn"), ("HOS", "Hosea", 14, "ho"),
        ("JOL", "Joel", 3, "jl"), ("AMO", "Amos", 9, "am"),
        ("OBA", "Obadiah", 1, "ob obad"), ("JON", "Jonah", 4, "jnh"),
        ("MIC", "Micah", 7, "mi"), ("NAM", "Nahum", 3, "na nah"),
        ("HAB", "Habakkuk", 3, "hb"), ("ZEP", "Zephaniah", 3, "zeph zep"),
        ("HAG", "Haggai", 2, "hg"), ("ZEC", "Zechariah", 14, "zech zc"),
        ("MAL", "Malachi", 4, "ml"), ("MAT", "Matthew", 28, "mt matt"),
        ("MRK", "Mark", 16, "mk mr mar"), ("LUK", "Luke", 24, "lk lu"),
        ("JHN", "John", 21, "jn joh"), ("ACT", "Acts", 28, "ac actsoftheapostles"),
        ("ROM", "Romans", 16, "ro rm"), ("1CO", "1 Corinthians", 16, "1cor"), ("2CO", "2 Corinthians", 13, "2cor"),
        ("GAL", "Galatians", 6, "ga"), ("EPH", "Ephesians", 6, "ep"),
        ("PHP", "Philippians", 4, "phil phlp"), ("COL", "Colossians", 4, "co"),
        ("1TH", "1 Thessalonians", 5, "1thess 1thes"), ("2TH", "2 Thessalonians", 3, "2thess 2thes"),
        ("1TI", "1 Timothy", 6, "1tim 1tm"), ("2TI", "2 Timothy", 4, "2tim 2tm"), ("TIT", "Titus", 3, "ti"),
        ("PHM", "Philemon", 1, "phile philem phlm pm"), ("HEB", "Hebrews", 13, "he"),
        ("JAS", "James", 5, "jam jm"), ("1PE", "1 Peter", 5, "1pet 1pt"), ("2PE", "2 Peter", 3, "2pet 2pt"),
        ("1JN", "1 John", 5, "1jhn 1joh"), ("2JN", "2 John", 1, "2jhn 2joh"), ("3JN", "3 John", 1, "3jhn 3joh"),
        ("JUD", "Jude", 1, "jd"), ("REV", "Revelation", 22, "re rv revelations apocalypse"),
    ]

    /// Short labels used by the passage picker and written into the entry field.
    private static let shortLabels = [
        "Gen", "Ex", "Lev", "Num", "Dt", "Jos",
        "Jdg", "Ru", "1Sm", "2Sm", "1Kg", "2Kg",
        "1Ch", "2Ch", "Ezr", "Neh", "Est", "Job",
        "Ps", "Pr", "Ecc", "Sos", "Isa", "Jer",
        "Lam", "Ez", "Dan", "Hos", "Jl", "Am",
        "Ob", "Jon", "Mic", "Nah", "Hab", "Zep",
        "Hag", "Zec", "Mal",
        "Mt", "Mk", "Lk", "Jn", "Ac", "Rom",
        "1Co", "2Co", "Gal", "Eph", "Php", "Col",
        "1Th", "2Th", "1Tm", "2Tm", "Tit", "Phm",
        "Heb", "Jas", "1Pt", "2Pt", "1Jn", "2Jn",
        "3Jn", "Jud", "Rev",
    ]

    static let all: [Book] = raw.enumerated().map { index, item in
        Book(id: index + 1, code: item.0, name: item.1, chapters: item.2,
             aliases: item.3.split(separator: " ").map(String.init), shortLabel: shortLabels[index])
    }

    static func book(_ id: Int) -> Book? { (1...all.count).contains(id) ? all[id - 1] : nil }
    static func name(_ id: Int) -> String { book(id)?.name ?? "Book \(id)" }

    static func verseLabel(_ bookId: Int, _ chapter: Int, _ start: Int, _ end: Int? = nil) -> String {
        let end = end ?? start
        return name(bookId) + " \(chapter):\(start)" + (end > start ? "–\(end)" : "")
    }
}

enum BookCategory: String, CaseIterable {
    case law, history, poetry, majorProphets, minorProphets, gospels, acts, pauline, general, prophecy

    var maxBookId: Int {
        switch self {
        case .law: 5
        case .history: 17
        case .poetry: 22
        case .majorProphets: 27
        case .minorProphets: 39
        case .gospels: 43
        case .acts: 44
        case .pauline: 57
        case .general: 65
        case .prophecy: 66
        }
    }

    var label: String {
        switch self {
        case .law: "Law"
        case .history: "History"
        case .poetry: "Poetry"
        case .majorProphets: "Major Prophets"
        case .minorProphets: "Minor Prophets"
        case .gospels: "Gospels"
        case .acts: "Acts"
        case .pauline: "Pauline Epistles"
        case .general: "General Epistles"
        case .prophecy: "Revelation"
        }
    }

    var shortLabel: String {
        switch self {
        case .law: "Law"
        case .history: "History"
        case .poetry: "Poetry"
        case .majorProphets: "Major"
        case .minorProphets: "Minor"
        case .gospels: "Gospels"
        case .acts: "Acts"
        case .pauline: "Paul"
        case .general: "General"
        case .prophecy: "Rev"
        }
    }

    var isOldTestament: Bool { maxBookId <= Books.oldTestamentCount }

    static func forBook(_ id: Int) -> BookCategory {
        allCases.first { id <= $0.maxBookId } ?? .prophecy
    }

    /// (light, dark) hex values for tile background, border and accent bar, matching styles.css.
    private var palette: (bg: (UInt32, UInt32), border: (UInt32, UInt32), bar: (UInt32, UInt32)) {
        switch self {
        case .law: ((0xfbf1d9, 0x3b3019), (0xdec488, 0x705a2d), (0xb8841f, 0xd7a84d))
        case .history: ((0xebf2dc, 0x26331c), (0xbfd09f, 0x516b3b), (0x648236, 0x94b862))
        case .poetry: ((0xf9e8e4, 0x3b2220), (0xe3b7ae, 0x784742), (0xb45a4e, 0xdf887c))
        case .majorProphets: ((0xfbe9d6, 0x3d2818), (0xe5ba90, 0x7c5130), (0xbd6425, 0xe3955a))
        case .minorProphets: ((0xf3ece1, 0x322a20), (0xcfc0a8, 0x695843), (0x896f4d, 0xbca17d))
        case .gospels: ((0xdff2e9, 0x18362a), (0x9fd0b9, 0x366f58), (0x247c56, 0x65c299))
        case .acts: ((0xdff2f4, 0x173438), (0x98ced4, 0x346a72), (0x1e7d8a, 0x64bfd0))
        case .pauline: ((0xe3eefb, 0x1c2c42), (0xa6c4eb, 0x3f608b), (0x3268ab, 0x74a9eb))
        case .general: ((0xebe8fb, 0x292442), (0xbdb4eb, 0x584e8d), (0x5b4cb3, 0x9e92e6))
        case .prophecy: ((0xf6e4f2, 0x3b1e36), (0xdfb0d6, 0x7a4170), (0x9b4189, 0xd482c4))
        }
    }

    var tileBackground: Color { Color(light: palette.bg.0, dark: palette.bg.1) }
    var tileBorder: Color { Color(light: palette.border.0, dark: palette.border.1) }
    var tileBar: Color { Color(light: palette.bar.0, dark: palette.bar.1) }
}
