import Foundation

struct VoiceCatalog: Codable, Equatable {
    struct Entry: Codable, Equatable, Identifiable {
        let slot: Int
        let name: String
        let available: Bool
        var id: Int { slot }
    }
    let revision: Int
    let default_slot: Int
    let mode: String
    let entries: [Entry]
    static let maxSlot = 32
    static let legacy = VoiceCatalog(revision:0,default_slot:1,mode:"legacy",
        entries:(1...3).map { Entry(slot:$0,name:"音色 \($0)",available:true) })
    static func validSlot(_ n:Int)->Bool {(1...maxSlot).contains(n)}
    var valid:Bool {
        revision>0 && ["legacy","catalog"].contains(mode) && (1...3).contains(default_slot)
        && (3...Self.maxSlot).contains(entries.count)
        && entries.map(\.slot)==Array(1...entries.count)
        && entries.contains(where:{$0.slot==default_slot&&$0.available})
        && entries.allSatisfy{entry in !entry.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
            && entry.name.utf16.count<=40
            && entry.name.unicodeScalars.allSatisfy{!CharacterSet.controlCharacters.contains($0)}}
    }
    // 1–3 retain documented local fallback. Extended selectors never clamp/fallback.
    static func reference(_ slot:Int,legacy:[String],extra:[Int:String])->String {
        guard validSlot(slot) else{return ""}
        if slot>3{return (extra[slot] ?? "").trimmingCharacters(in:.whitespacesAndNewlines)}
        guard let first=legacy.first else{return ""}
        let value=legacy.indices.contains(slot-1) ? legacy[slot-1].trimmingCharacters(in:.whitespacesAndNewlines):""
        return value.isEmpty ? first.trimmingCharacters(in:.whitespacesAndNewlines) : value
    }
    static func configuredExtended(saved:[Int:String],hasFishKey:Bool,catalog:VoiceCatalog)->[Int] {
        guard hasFishKey else{return []}
        return catalog.entries.filter{ $0.slot>3 && ((try? FishSpeechPlan.normalizedVoice(saved[$0.slot] ?? "")) ?? "") != "" }.map(\.slot)
    }
    struct Announcement:Encodable {
        let version=1
        let slots:[Int]
    }
}
