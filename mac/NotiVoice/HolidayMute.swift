import Foundation

enum HolidayKind: String, CaseIterable, Codable {
    case china, federalUS, nyse
    var label: String {
        switch self {
        case .china: return "中国大陆假期"
        case .federalUS: return "美国联邦假日"
        case .nyse: return "美股休市日"
        }
    }
    var zone: TimeZone {
        TimeZone(identifier:self == .china ? "Asia/Shanghai" : "America/New_York")!
    }
}
struct HolidayYear: Codable, Equatable {
    let kind: HolidayKind
    let year: Int
    let days: [String:String]
    let source: String
    let checkedAt: Date?
}
struct HolidayBook {
    var records: [HolidayYear] = []
    static func cal(_ zone:TimeZone) -> Calendar {
        var c = Calendar(identifier:.gregorian); c.timeZone=zone; return c
    }
    static func key(_ date:Date,in zone:TimeZone) -> String {
        let c=cal(zone).dateComponents([.year,.month,.day],from:date)
        return String(format:"%04d-%02d-%02d",c.year!,c.month!,c.day!)
    }
    static func validDate(_ key:String) -> Bool {
        let a=key.split(separator:"-").compactMap{Int($0)}
        guard a.count==3, key.count==10, let z=TimeZone(secondsFromGMT:0) else{return false}
        let c=cal(z)
        guard let d=c.date(from:DateComponents(year:a[0],month:a[1],day:a[2])) else{return false}
        return Self.key(d,in:z)==key
    }
    func name(at date:Date, kind:HolidayKind) -> String? {
        let k=Self.key(date,in:kind.zone)
        return records.filter{$0.kind==kind}.compactMap{$0.days[k]}.first
    }
    static func seed() -> HolidayBook {
        func year(_ kind:HolidayKind,_ y:Int,_ entries:[(String,String)],_ source:String)->HolidayYear {
            HolidayYear(kind:kind,year:y,days:Dictionary(uniqueKeysWithValues:entries.map{("\(y)-\($0.0)",$0.1)}),source:source,checkedAt:nil)
        }
        func span(_ month:Int,_ range:ClosedRange<Int>,_ title:String)->[(String,String)] {
            range.map{(String(format:"%02d-%02d",month,$0),title)}
        }
        let cn=span(1,1...3,"元旦")+span(2,5...13,"春节")+span(4,3...5,"清明节")+span(5,1...5,"劳动节")+span(6,9...9,"端午节")+span(9,15...15,"中秋节")+span(10,1...7,"国庆节")
        let federal:[(String,String)]=[("01-01","元旦"),("01-18","马丁·路德·金纪念日"),("02-15","华盛顿诞辰"),("05-31","阵亡将士纪念日"),("06-18","六月节"),("07-05","独立日"),("09-06","劳动节"),("10-11","哥伦布日"),("11-11","退伍军人节"),("11-25","感恩节"),("12-24","圣诞节")]
        let ny27:[(String,String)]=[("01-01","元旦"),("01-18","马丁·路德·金纪念日"),("02-15","华盛顿诞辰"),("03-26","耶稣受难日"),("05-31","阵亡将士纪念日"),("06-18","六月节"),("07-05","独立日"),("09-06","劳动节"),("11-25","感恩节"),("12-24","圣诞节")]
        let ny28:[(String,String)]=[("01-17","马丁·路德·金纪念日"),("02-21","华盛顿诞辰"),("04-14","耶稣受难日"),("05-29","阵亡将士纪念日"),("06-19","六月节"),("07-04","独立日"),("09-04","劳动节"),("11-23","感恩节"),("12-25","圣诞节")]
        let ny29:[(String,String)]=[("01-01","元旦"),("01-15","马丁·路德·金纪念日"),("02-19","华盛顿诞辰"),("03-30","耶稣受难日"),("05-28","阵亡将士纪念日"),("06-19","六月节"),("07-04","独立日"),("09-03","劳动节"),("11-22","感恩节"),("12-25","圣诞节")]
        let fed28:[(String,String)]=[("01-17","马丁·路德·金纪念日"),("02-21","华盛顿诞辰"),("05-29","阵亡将士纪念日"),("06-19","六月节"),("07-04","独立日"),("09-04","劳动节"),("10-09","哥伦布日"),("11-10","退伍军人节"),("11-23","感恩节"),("12-25","圣诞节")]
        let f28=year(.federalUS,2028,fed28,opmURL)
        return HolidayBook(records:[
            year(.china,2027,cn,"https://chinajob.mohrss.gov.cn/c/2026-11-09/635850.shtml"),
            year(.federalUS,2027,federal,opmURL),
            HolidayYear(kind:.federalUS,year:2028,days:f28.days.merging(["2027-12-31":"元旦（补休）"]){a,_ in a},source:f28.source,checkedAt:nil),
            year(.nyse,2027,ny27,nyseURL),year(.nyse,2028,ny28,nyseURL),year(.nyse,2029,ny29,nyseURL)
        ])
    }
    static let opmURL="https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/"
    static let nyseURL="https://www.nyse.com/trade/hours-calendars"
    static func matches(_ pattern:String,_ text:String)->[[String]] {
        guard let re=try? NSRegularExpression(pattern:pattern,options:[.caseInsensitive,.dotMatchesLineSeparators]) else{return []}
        return re.matches(in:text,range:NSRange(text.startIndex...,in:text)).map{m in
            (0..<m.numberOfRanges).map{i in Range(m.range(at:i),in:text).map{String(text[$0])} ?? ""}
        }
    }
    static func plain(_ html:String)->String {
        html.replacingOccurrences(of:"(?is)<(sup|span)[^>]*>.*?</\\1>",with:" ",options:.regularExpression)
            .replacingOccurrences(of:"(?s)<[^>]+>",with:" ",options:.regularExpression)
            .replacingOccurrences(of:"&nbsp;|&#160;",with:" ",options:.regularExpression)
            .replacingOccurrences(of:"&rsquo;|&#8217;|’",with:"'",options:.regularExpression)
            .replacingOccurrences(of:"\\s+",with:" ",options:.regularExpression)
            .trimmingCharacters(in:.whitespacesAndNewlines)
    }
    static let months=["January","February","March","April","May","June","July","August","September","October","November","December"]
    static func parseDate(_ s:String,year:Int)->String? {
        let re="(?i)\\b("+months.joined(separator:"|")+")\\s+(\\d{1,2})(?:,\\s*(\\d{4}))?"
        guard let m=matches(re,s).first,let month=months.firstIndex(where:{$0.lowercased()==m[1].lowercased()}),let day=Int(m[2]) else{return nil}
        // OPM New Year's Day may be observed on the preceding Dec 31.
        let actual=Int(m[3]) ?? (month==11 && day==31 && s.lowercased().contains("december") ? year-1:year)
        guard (year-1...year).contains(actual) else{return nil}
        let key=String(format:"%04d-%02d-%02d",actual,month+1,day)
        return validDate(key) ? key:nil
    }
    static func parseUS(_ html:String,year:Int,now:Date)->HolidayYear? {
        let tables=matches("<table\\b[^>]*>.*?</table>",html).map{$0[0]}
        guard let table=tables.first(where:{plain($0).contains("\(year) Holiday Schedule")}) else{return nil}
        var days:[String:String]=[:]; var count=0
        let known=["new year's","martin luther king","washington","memorial day","juneteenth","independence day","labor day","columbus day","veterans day","thanksgiving","christmas"]
        for row in matches("<tr\\b[^>]*>(.*?)</tr>",table) {
            let cells=matches("<td\\b[^>]*>(.*?)</td>",row[1]).map{plain($0[1])}
            guard cells.count==2 else{continue}
            let title=cells[1]
            if title.lowercased().contains("inauguration"){continue}
            guard known.contains(where:{title.lowercased().contains($0)}),let date=parseDate(cells[0],year:year),days[date]==nil else{return nil}
            days[date]=title;count+=1
        }
        guard count==11 else{return nil}
        return HolidayYear(kind:.federalUS,year:year,days:days,source:opmURL,checkedAt:now)
    }
    static func parseNYSE(_ html:String,year:Int,now:Date)->HolidayYear? {
        let titles=["new year's day","martin luther king","washington's birthday","good friday","memorial day","juneteenth","independence day","labor day","thanksgiving day","christmas day"]
        for table in matches("<table\\b[^>]*>.*?</table>",html) {
            let rows=matches("<tr\\b[^>]*>(.*?)</tr>",table[0]).map{matches("<t[dh]\\b[^>]*>(.*?)</t[dh]>",$0[1]).map{plain($0[1])}}
            guard let header=rows.first(where:{$0.contains(String(year)) && $0.first?.lowercased().contains("holiday")==true}),
                  let col=header.firstIndex(of:String(year)) else{continue}
            var days:[String:String]=[:];var seen=Set<Int>();var invalid=false
            for cells in rows where cells.count>col {
                guard let title=cells.first,let index=titles.firstIndex(where:{title.lowercased().contains($0)}) else{continue}
                guard seen.insert(index).inserted else{invalid=true;break}
                let value=cells[col]
                if index==0 && (value.contains("—") || value=="-" || value.lowercased().contains("not observed")){continue}
                guard let d=parseDate(value,year:year),d.hasPrefix(String(year)),days[d]==nil else{invalid=true;break}
                days[d]=title
            }
            if !invalid && seen.count==10 && (9...10).contains(days.count) {return HolidayYear(kind:.nyse,year:year,days:days,source:nyseURL,checkedAt:now)}
        }
        return nil
    }
    private struct ChinaFeed:Decodable {
        struct Day:Decodable {let name:String;let date:String;let isOffDay:Bool}
        let year:Int;let papers:[String];let days:[Day]
    }
    static func parseChina(_ data:Data,year:Int,now:Date)->HolidayYear? {
        guard let f=try? JSONDecoder().decode(ChinaFeed.self,from:data),f.year==year,
              let source=f.papers.first,let u=URL(string:source),u.scheme=="https",u.host=="www.gov.cn",
              u.path.hasPrefix("/zhengce/"),(20...60).contains(f.days.count) else{return nil}
        var days:[String:String]=[:];var seen=Set<String>();var names=Set<String>()
        for d in f.days {
            guard validDate(d.date),d.date.hasPrefix(String(year)),!d.name.isEmpty,seen.insert(d.date).inserted else{return nil}
            if d.isOffDay {days[d.date]=d.name;names.insert(d.name)}
        }
        guard (20...40).contains(days.count),names.count>=6 else{return nil}
        // Published baseline is independently checked against the 2027 State Council notice.
        if year==2027,let seed=seed().records.first(where:{$0.kind == .china}),Set(seed.days.keys) != Set(days.keys) {return nil}
        return HolidayYear(kind:.china,year:year,days:days,source:source,checkedAt:now)
    }
    mutating func merge(_ new:HolidayYear) {records.removeAll{$0.kind==new.kind && $0.year==new.year};records.append(new)}
    mutating func load(_ settings:UserDefaults) {
        guard let bytes=settings.data(forKey:"holidayCache.v1"),let cache=try? JSONDecoder().decode([HolidayYear].self,from:bytes) else{return}
        for r in cache where !r.days.isEmpty && r.days.keys.allSatisfy({Self.validDate($0)}) && r.checkedAt != nil {merge(r)}
    }
    func save(_ settings:UserDefaults) {if let bytes=try? JSONEncoder().encode(records.filter{$0.checkedAt != nil}) {settings.set(bytes,forKey:"holidayCache.v1")}}
    static func parseMessageDate(_ text:String)->Date? {
        let f=ISO8601DateFormatter();f.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        return f.date(from:text) ?? ISO8601DateFormatter().date(from:text)
    }
}

extension PlaybackPolicy {
    static func inHours(enabled:Bool,start:String,end:String,at date:Date,calendar:Calendar)->Bool {
        guard enabled else{return true}
        guard validTime(start),validTime(end) else{return false}
        func minute(_ s:String)->Int {let p=s.split(separator:":").compactMap{Int($0)};return p[0]*60+p[1]}
        let a=minute(start),b=minute(end),c=calendar.dateComponents([.hour,.minute],from:date),n=(c.hour ?? 0)*60+(c.minute ?? 0)
        return a==b || (a<b ? n>=a && n<b : n>=a || n<b)
    }
    static func scheduledReason(at date:Date,scheduleOn:Bool,start:String,end:String,calendar:Calendar,holidays:HolidayBook,kinds:Set<HolidayKind>)->String? {
        if !inHours(enabled:scheduleOn,start:start,end:end,at:date,calendar:calendar){return "时段"}
        for kind in HolidayKind.allCases where kinds.contains(kind) {
            if let name=holidays.name(at:date,kind:kind){return "\(kind.label) · \(name)"}
        }
        return nil
    }
}
