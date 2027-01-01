import SwiftUI
import AppKit
import AVFoundation
import Security
import ServiceManagement

// P1-A：回执结果分类。409/404 是协议异常，不是送达确认；只有 2xx + {"ok":true} 才算 delivered。
enum AckOutcome: Equatable {
    case delivered
    case retry
    case quarantine(String)
}

enum AckClassifier {
    /// 纯函数，供 XCTest 覆盖 200/409/404/500/超时/坏响应体，不依赖网络
    static func classify(statusCode: Int, body: Data?) -> AckOutcome {
        if statusCode == 409 || statusCode == 404 {
            let text = body.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            return .quarantine("HTTP \(statusCode)：\(String(text.prefix(200)))")
        }
        guard (200...299).contains(statusCode) else { return .retry }
        guard let d = body,
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              j["ok"] as? Bool == true else { return .retry }
        return .delivered
    }
}

struct Notice: Codable, Identifiable, Hashable {
    let seq: Int
    let id: String
    let text: String
    let created_at: String
    let voice_slot: Int?
    let title: String?      // V1.1
    let content: String?    // V1.1
    let priority: String?   // V1.1
}
struct Feed: Decodable { let messages: [Notice]; let next_cursor: Int; let has_more: Bool; let voice_catalog: VoiceCatalog? }
struct HistoryItem: Codable, Identifiable {
    let id: String
    let text: String
    let timestamp: Date
    var result: String
    var voiceSlot: Int?
}

// 依据 Fish Audio 官方文档 2026-12；未知模型会按默认付费模型处理，因此禁止自由发送未知 ID。探测仅免费。
struct FishModelOption: Identifiable {
    let id: String
    let name: String
    let note: String
    let isFree: Bool
    let isDeprecated: Bool
    static let candidates: [FishModelOption] = [
        FishModelOption(id:"s2.1-pro-free",name:"S2.1 Pro Free",note:"首选 · 旧免费版仍服务，未公布关闭日期",isFree:true,isDeprecated:true),
        FishModelOption(id:"s3-pro-free",name:"S3 Pro Free",note:"新版免费 · 公平使用限制",isFree:true,isDeprecated:false),
        FishModelOption(id:"s3-pro",name:"S3 Pro",note:"推荐生产模型 · 付费，需账户 API credit",isFree:false,isDeprecated:false),
        FishModelOption(id:"s2.1-pro",name:"S2.1 Pro",note:"上一代 · 付费，需账户 API credit",isFree:false,isDeprecated:false),
        FishModelOption(id:"s2-pro",name:"S2 Pro",note:"上一代 · 旁白与多说话人 · 付费",isFree:false,isDeprecated:false),
        FishModelOption(id:"drama-3",name:"Drama 3",note:"自然语言指导表演 · 付费",isFree:false,isDeprecated:false),
        FishModelOption(id:"s1",name:"S1",note:"已弃用 · 2026-12-31 退役，不建议新用",isFree:false,isDeprecated:true)
    ]
}

@MainActor final class VoiceStore: ObservableObject {
    @Published private(set) var workspace: String?
    @Published private(set) var connectionFeedback = ""
    @Published private(set) var changingConnection = false
    private var expectedDevice: String?
    private var missingProfile = false
    private var activeToken = ""
    private let root: URL
    private let isolated: Bool
    private let transport: URLSession
    private let settings: UserDefaults
    private let previewPlayer: (@MainActor (String, Int, VoiceSample) async -> Bool)?
    var connectionName: String { String((deviceId ?? "").prefix(8)) }
    var connectionBusy: Bool { polling || flushing || draining || speaking }
    @Published var model = FishModelPolicy.defaultModel
    var selectedFreeModel: String? { FishModelPolicy.selectedFree(model) }
    @Published var dictionaryID = ""
    @Published var dictionaryVersionID = ""
    @Published var detectedModels: [FishModelOption] = []
    @Published var detectingModels = false
    @Published var modelDetectStatus = ""
    @Published private(set) var testingSynthesis = false
    @Published private(set) var synthesisTestStatus = ""
    @Published private(set) var synthesisDiagnostic: FishSpeechDiagnostic?
    @Published var voice = ""
    @Published var voice2 = ""
    @Published var voice3 = ""
    @Published var extraVoiceRefs: [Int:String] = [:]
    @Published private(set) var voiceCatalog = VoiceCatalog.legacy
    @Published private(set) var voiceCatalogIssue = ""
    private var lastVoiceAnnouncement: String?
    private var lastVoiceAttempt: Date?
    private var extraVoiceKey: String { "extendedVoiceRefs.v1."+(expectedDevice ?? "local") }
    private var savedExtraVoices: [Int:String] {
        Dictionary(uniqueKeysWithValues:(settings.dictionary(forKey:extraVoiceKey) ?? [:]).compactMap { key,value in
            guard let slot=Int(key),String(slot)==key,(4...VoiceCatalog.maxSlot).contains(slot),let ref=value as? String else{return nil}
            return (slot,ref)
        })
    }
    var voiceSlots: [VoiceCatalog.Entry] { voiceCatalog.entries }
    private var savedFishKey = false
    private func voiceReady(_ slot:Int)->Bool {
        slot<=3 || (savedFishKey && !VoiceCatalog.reference(slot,legacy:[],extra:savedExtraVoices).isEmpty)
    }
    private func resetVoiceCatalog() {
        voiceCatalog = .legacy;voiceCatalogIssue="";extraVoiceRefs=savedExtraVoices
        defaultVoiceSlot=settings.object(forKey:"defaultVoiceSlot") as? Int ?? 1
        lastVoiceAnnouncement=nil;lastVoiceAttempt=nil
    }
    private func acceptVoiceCatalog(_ next:VoiceCatalog) {
        guard next.valid else{return}
        voiceCatalog=next;voiceCatalogIssue=""
        if next.mode=="catalog" {defaultVoiceSlot=next.default_slot}
    }
    private func announceVoiceCatalogIfNeeded(_ next:VoiceCatalog) async {
        guard next.valid else{return}
        acceptVoiceCatalog(next)
        guard !isolated else{return}
        let slots=VoiceCatalog.configuredExtended(saved:savedExtraVoices,hasFishKey:savedFishKey,catalog:next)
        let signature=slots.map(String.init).joined(separator:",")
        guard lastVoiceAnnouncement != signature else{return}
        let now=clock()
        if let last=lastVoiceAttempt,now.timeIntervalSince(last)<10{return}
        lastVoiceAttempt=now
        guard let base=workspace,let url=URL(string:base)?.appendingPathComponent("device/voice-catalog") else{return}
        // Only stable integer slot IDs are transmitted, never Fish reference/credentials.
        var req=URLRequest(url:url,timeoutInterval:3)
        req.httpMethod="POST";req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        req.setValue("Bearer "+activeToken,forHTTPHeaderField:"Authorization")
        req.httpBody=try? JSONEncoder().encode(VoiceCatalog.Announcement(slots:slots))
        if let (data,response)=try? await transport.data(for:req),
           (response as? HTTPURLResponse)?.statusCode==200,
           let result=try? JSONDecoder().decode(VoiceCatalog.self,from:data),result.valid{
            lastVoiceAnnouncement=signature;acceptVoiceCatalog(result)
        }
    }
    @Published var defaultVoiceSlot = UserDefaults.standard.object(forKey:"defaultVoiceSlot") as? Int ?? 1
    @Published var cacheCount = 0
    @Published var fishKey = ""
    @Published var interval = max(3,UserDefaults.standard.integer(forKey:"interval") == 0 ? 5 : UserDefaults.standard.integer(forKey:"interval"))
    @Published var start = UserDefaults.standard.string(forKey:"start") ?? "08:30"
    @Published var end = UserDefaults.standard.string(forKey:"end") ?? "23:00"
    @Published var scheduleOn = UserDefaults.standard.object(forKey:"scheduleOn") as? Bool ?? true
    @Published var enabled = UserDefaults.standard.object(forKey:"enabled") as? Bool ?? true
    @Published var launchAtLogin = false
    @Published var status = "准备连接"
    @Published var saveFeedback = ""
    @Published var history: [HistoryItem] = []
    @Published var speaking = false
    @Published var volume: Double = UserDefaults.standard.object(forKey:"volume") as? Double ?? 0.8
    @Published var speed = UserDefaults.standard.object(forKey:"speed") as? Double ?? 1
    @Published var followFocus = UserDefaults.standard.bool(forKey:"followFocus")
    @Published var muted = UserDefaults.standard.bool(forKey:"muted") {
        didSet {
            if !isolated { UserDefaults.standard.set(muted,forKey:"muted") }
            if muted || oldValue {
                do { try db?.setState("quietThrough",String(clock().timeIntervalSince1970)); try db?.silenceQueued(); try loadHistoryFromDB() } catch { enterStorageFault("静音状态保存失败",error) }
                AudioCoordinator.shared.stopAutomaticIfMuted()
            }
        }
    }
    @Published var holidayChina = false
    @Published var holidayUS = false
    @Published var holidayNYSE = false
    @Published private(set) var holidayStatus = "假期日历未启用"
    private var holidayBook = HolidayBook.seed()
    private var holidayRefreshing = false
    private var lastHolidayAttempt: Date?
    private var clock: () -> Date = { Date() }
    private var automaticPlayer: ((String, Int) async -> Bool)?
    private var holidayKinds: Set<HolidayKind> {
        var kinds=Set<HolidayKind>()
        if isolated ? holidayChina : settings.bool(forKey:"holidayChina") {kinds.insert(.china)}
        if isolated ? holidayUS : settings.bool(forKey:"holidayUS") {kinds.insert(.federalUS)}
        if isolated ? holidayNYSE : settings.bool(forKey:"holidayNYSE") {kinds.insert(.nyse)}
        return kinds
    }
    private func scheduledMute(at date:Date)->String? {
        PlaybackPolicy.scheduledReason(at:date,scheduleOn:isolated ? scheduleOn : (settings.object(forKey:"scheduleOn") as? Bool ?? true),
            start:isolated ? start : (settings.string(forKey:"start") ?? "08:30"),
            end:isolated ? end : (settings.string(forKey:"end") ?? "23:00"),calendar:DisplayClock.shared.calendar,holidays:holidayBook,kinds:holidayKinds)
    }
    private var muteReason: String? {
        if muted {return "手动"}
        if PlaybackPolicy.quiet(muted:false,follow:followFocus){return "系统专注"}
        return scheduledMute(at:clock())
    }
    var isQuiet: Bool { muteReason != nil }
    private func refreshHolidayIfNeeded(force:Bool=false) {
        guard !isolated,!holidayRefreshing,!holidayKinds.isEmpty else{return}
        let now=clock(), kinds=holidayKinds
        if !force,let last=lastHolidayAttempt,now.timeIntervalSince(last)<86400{return}
        lastHolidayAttempt=now;holidayRefreshing=true;holidayStatus="正在更新假期日历…"
        Task { @MainActor in
            defer {holidayRefreshing=false}
            var results:[String]=[]
            for kind in kinds.sorted(by:{$0.rawValue<$1.rawValue}) {
                let year=HolidayBook.cal(kind.zone).component(.year,from:now)
                let years = kind == .china ? [year] : [year,year+1]
                var sourceOK=false
                let urls=kind == .china ? years.map{"https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/\($0).json"} : [kind == .federalUS ? HolidayBook.opmURL : HolidayBook.nyseURL]
                for address in urls {
                    guard let url=URL(string:address) else{continue}
                    var request=URLRequest(url:url,timeoutInterval:8)
                    request.setValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",forHTTPHeaderField:"User-Agent")
                    guard let (bytes,response)=try? await DeviceTransport.session.data(for:request),
                          (response as? HTTPURLResponse)?.statusCode==200,bytes.count<=2_000_000 else{continue}
                    if kind == .china {
                        if let item=HolidayBook.parseChina(bytes,year:year,now:now){holidayBook.merge(item);sourceOK=true}
                    } else if let html=String(data:bytes,encoding:.utf8) {
                        for y in years {
                            let item=kind == .federalUS ? HolidayBook.parseUS(html,year:y,now:now) : HolidayBook.parseNYSE(html,year:y,now:now)
                            if let item {holidayBook.merge(item);if y==year {sourceOK=true}}
                        }
                    }
                }
                let available=holidayBook.records.contains{$0.kind==kind && $0.year==year}
                results.append(kind.label + (sourceOK ? " 已更新" : available ? " 使用已核缓存" : " 日历暂缺"))
            }
            holidayBook.save(settings)
            holidayStatus=results.joined(separator:"；")
            if isQuiet { AudioCoordinator.shared.stopAutomaticIfMuted() }
        }
    }
    @Published var pauseOtherAudio = UserDefaults.standard.object(forKey:"pauseOtherAudio") as? Bool ?? false
    // 可靠性状态（V1.1）
    @Published var queuedCount = 0
    @Published var attentionCount = 0
    @Published var ackPending = 0
    @Published var ackQuarantined = 0   // P1-A：409/404 隔离回执，等待人工检查
    @Published var lastSync: Date?
    @Published var bootstrapped: Bool = false
    // 启动自检状态机（V1.1 里程碑引入）：状态灯/文案以真实检查结果为准，不再看 enabled 开关脸色
    @Published var health: Health = .checking
    @Published var storageFaultDetail = ""
    enum Health {
        case checking, paused, offHours, unconfigured, invalidToken, unreachable, storageFault, playing, ok
    }
    var statusDot: Color {
        switch health {
        case .ok, .playing: return .green
        case .paused, .offHours: return .gray
        case .checking: return .yellow
        case .unconfigured: return .orange
        case .invalidToken, .unreachable, .storageFault: return .red
        }
    }
    var statusLine: String {
        switch health {
        case .checking: return "正在自检…"
        case .paused: return "语音通知助手 · 已暂停"
        case .offHours: return "语音通知助手 · 静音中（接收正常）"
        case .unconfigured: return "请从网页连接 Mac"
        case .invalidToken: return "语音通知助手 · 连接已失效"
        case .unreachable: return "语音通知助手 · 无法连接服务器"
        case .storageFault: return "语音通知助手 · 本地数据库故障，可靠投递已暂停"
        case .playing: return "语音通知助手 · 播报中"
        case .ok: return "语音通知助手 · 运行中 · 已连接"
        }
    }

    // FIX-03：主库失败不再降级到临时库。db 为 nil 即存储故障，可靠处理全部暂停。
    private var db: Persistence?
    private var deviceId: String?
    private var dbPath: String
    private var timer: Timer?
    private var ackTimer: Timer?
    private var polling = false
    private var draining = false
    private var flushing = false
    private var cacheDir: URL
    private var diagURL: URL

    private static func appSupportDir() -> URL {
        let dir = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent(RuntimeIdentity.directory,isDirectory:true)
        try? FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
        return dir
    }

    /// sandboxRoot 仅供 XCTest 注入临时目录，避免测试触碰用户真实库 / Keychain / 音频缓存
    init(sandboxRoot: URL? = nil, transport: URLSession = DeviceTransport.session,
         testSettings: UserDefaults? = nil,
         testPreviewPlayer: (@MainActor (String, Int, VoiceSample) async -> Bool)? = nil,
         testClock: (() -> Date)? = nil,
         testAutomaticPlayer: ((String, Int) async -> Bool)? = nil) {
        self.transport = transport
        isolated = sandboxRoot != nil
        // Only isolated XCTest runs may override settings/preview transport.
        settings = sandboxRoot != nil ? (testSettings ?? UserDefaults(suiteName:"NotiVoice.test.\(UUID().uuidString)")!) : .standard
        previewPlayer = sandboxRoot != nil ? testPreviewPlayer : nil
        if isolated, let testClock {clock=testClock}
        automaticPlayer=isolated ? testAutomaticPlayer : nil
        holidayChina=settings.bool(forKey:"holidayChina")
        holidayUS=settings.bool(forKey:"holidayUS")
        holidayNYSE=settings.bool(forKey:"holidayNYSE")
        holidayBook.load(settings)
        let storageRoot = sandboxRoot ?? VoiceStore.appSupportDir()
        root = storageRoot
        let profileID = sandboxRoot == nil ? UserDefaults.standard.string(forKey:RuntimeIdentity.profileKey) : nil
        let profile = profileID.flatMap(DeviceProfile.load)
        let dir = profile.map { storageRoot.appendingPathComponent($0.folder) } ?? storageRoot
        let dbURL = dir.appendingPathComponent("notivoice.sqlite")
        dbPath = dbURL.path
        cacheDir = dir.appendingPathComponent("audio-cache",isDirectory:true)
        diagURL = dir.appendingPathComponent("diagnostic.log")
        if !holidayKinds.isEmpty { holidayStatus="使用已核日历缓存，联网自动更新" }
        model = settings.string(forKey:"model") ?? FishModelPolicy.defaultModel
        voice = settings.string(forKey:"voice") ?? ""
        voice2 = settings.string(forKey:"voice2") ?? ""
        voice3 = settings.string(forKey:"voice3") ?? ""
        let pronunciation = FishDictionaryReference.read(from:settings)
        dictionaryID = pronunciation.id
        dictionaryVersionID = pronunciation.version
        try? FileManager.default.createDirectory(at:cacheDir,withIntermediateDirectories:true)
        if isolated { muted = false; followFocus = false }
        if sandboxRoot == nil { fishKey = Keychain.read() ?? "" }
        if profileID != nil && profile == nil {
            missingProfile = true
            enterStorageFault("连接凭证不可用，请在网页重新连接", URLError(.userAuthenticationRequired))
            return
        }
        if let profile {
            expectedDevice = profile.id
            workspace = profile.base
            activeToken = profile.token
        }
        resetVoiceCatalog()
        if profile != nil || isolated {
        // FIX-03：主库打开/迁移失败 → 进入存储故障态（红灯 + 可重连），不再创建临时库冒充正常。
        // 保留原文件，不重建不删除；修复前不拉取、不推进游标、不播报、不发 ACK。
        do {
            let p = try openWorkspace()
            db = p
            deviceId = try p.ensureDeviceId()
            bootstrapped = ((try p.getState("bootstrapped")) ?? "") == "1"
            try loadHistoryFromDB()
            try p.recoverInterrupted()   // 崩溃恢复：playing → queued（T04）
        } catch {
            db = nil; deviceId = nil
            enterStorageFault("数据库打开/初始化失败", error)
        }
        } else {
            health = .unconfigured
            status = "请登录网页，点击「连接 Mac」"
        }
        // 配置串行播放调度器
        configureCoordinator()
        // 注入 sandboxRoot 的测试进程不触碰系统登录项（SMAppService 在非 .app bundle 会超时约 40s）
        if sandboxRoot == nil, #available(macOS 13.0, *) { launchAtLogin = SMAppService.mainApp.status == .enabled }
        let savedModels = settings.stringArray(forKey:FishModelPolicy.detectedScopeKey) ?? []
        detectedModels = FishModelOption.candidates.filter { $0.isFree && savedModels.contains($0.id) }
        if !detectedModels.isEmpty { modelDetectStatus="以下仅为上次免费作用域匹配的缓存结果，可重新检测当前模型" }
        else if !(settings.stringArray(forKey:"detectedModelIDs") ?? []).isEmpty { modelDetectStatus="旧版检测未核免费作用域，请重新检测当前免费模型" }
        refreshCacheCount()
        if !isolated { Task { @MainActor in self.startIfNeeded() } }
    }

    // FIX-03：存储故障统一入口（打开失败 / 关键写入失败都会进入）
    private func enterStorageFault(_ context: String, _ error: Error) {
        health = .storageFault
        storageFaultDetail = "\(context)：\(describe(error))"
        status = "本地数据库故障，可靠投递已暂停。修复后点「重新连接数据库」。"
    }

    private func describe(_ error: Error) -> String {
        if let nv = error as? NVError {
            switch nv {
            case .openFailed(let rc): return "打开失败 rc=\(rc)"
            case .execFailed(let m): return "SQL 执行失败：\(m)"
            case .prepareFailed(let rc, let m): return "prepare 失败 rc=\(rc)：\(m)"
            case .bindFailed(let rc, let m): return "bind 失败 rc=\(rc)：\(m)"
            case .stepFailed(let rc, let m): return "step 失败 rc=\(rc)：\(m)"
            case .unknownJob(let id): return "任务不存在 \(id)"
            case .notPlaying(let s): return "任务状态非法 \(s)"
            case .verifyFailed(let m): return "验证失败：\(m)"
            }
        }
        return error.localizedDescription
    }

    var storageOK: Bool { db != nil && health != .storageFault }

    /// FIX-03：「重新连接数据库」——重新打开原路径；成功后先恢复本地队列与 Outbox，再启动网络拉取。
    private func openWorkspace() throws -> Persistence {
        guard !missingProfile else { throw URLError(.userAuthenticationRequired) }
        if expectedDevice != nil && !FileManager.default.fileExists(atPath:dbPath) {
            throw NVError.verifyFailed("本机数据库缺失，请恢复备份或重新授权")
        }
        let database = try Persistence(path:dbPath)
        if let expectedDevice, try database.getState("device_id") != expectedDevice {
            throw NVError.verifyFailed("本机设备不匹配，请重新授权")
        }
        return database
    }

    func retryStorage() {
        guard health == .storageFault, !changingConnection else { return }
        do {
            let p = try openWorkspace()
            try p.healthProbe()
            db = p
            deviceId = try p.ensureDeviceId()
            bootstrapped = ((try p.getState("bootstrapped")) ?? "") == "1"
            try loadHistoryFromDB()
            try p.recoverInterrupted()
            // P1-D：只有全部步骤成功才允许从故障态恢复并重建定时器
            storageFaultDetail = ""
            health = .checking
            status = "数据库已重新连接，恢复本地队列…"
            resetTimer()
            Task { @MainActor in await self.updateReliability(); await self.poll() }
        } catch {
            db = nil; deviceId = nil       // 不留半初始化状态，避免 flushAcks 继续发回执
            timer?.invalidate(); timer = nil
            ackTimer?.invalidate(); ackTimer = nil
            enterStorageFault("重新连接数据库失败", error)
        }
    }

    private func loadHistoryFromDB() throws {
        guard let db = db else { return }
        let rows = try db.recentHistory(limit:500)
        history = rows.compactMap { r -> HistoryItem? in
            guard let id = r["id"] as? String, let text = r["text"] as? String,
                  let res = r["result"] as? String, let ts = r["occurredAt"] as? TimeInterval else { return nil }
            return HistoryItem(id:id, text:text, timestamp: Date(timeIntervalSince1970:ts), result:res, voiceSlot:(r["slot"] as? Int) ?? defaultVoiceSlot)
        }
    }

    func startIfNeeded() {
        guard storageOK, timer == nil else { return }   // P1-D：故障态不启动任何网络任务
        resetTimer()
    }

    // Suspend new polls/ACKs during handoff. An in-flight request must finish on its original profile.
    private func waitForIdle() async {
        while connectionBusy { try? await Task.sleep(nanoseconds:100_000_000) }
    }

    private func retire(_ old: DeviceProfile?) async -> Bool {
        guard let old else { return true }
        let cleared = isolated || DeviceProfile.forget(old.id)
        let revoked = await DeviceTransport.disconnect(base:old.base,token:old.token,using:transport)
        return cleared && revoked
    }

    private var currentProfile: DeviceProfile? {
        guard let workspace, let id = expectedDevice else { return nil }
        return DeviceProfile(base:workspace,id:id,token:activeToken)
    }

    func connect(_ invite:ConnectionInvite) async -> Bool {
        guard !changingConnection else { return false }
        changingConnection = true
        connectionFeedback = "正在连接…"
        defer { changingConnection = false; if !isolated { resetTimer() } }
        do {
            let old = currentProfile
            let (profile,cursor) = try await invite.claim(using:transport)
            await waitForIdle()
            do { try activate(profile,cursor:cursor) }
            catch {
                if old?.id != profile.id {
                    _ = await DeviceTransport.disconnect(base:profile.base, token:profile.token, using:transport)
                }
                connectionFeedback = "本机无法保存新连接，请检查磁盘与钥匙串后从网页重试。"
                return false
            }
            let retired = await retire(old)
            connectionFeedback = profile.base + (retired ? " 已连接。只接收授权后的新通知。" : " 已连接。请在原网站检查并撤销旧设备。")
            return true
        } catch {
            connectionFeedback = "请求已过期、已使用或网络不可用。请回到网页重新点击「连接 Mac」。"
            return false
        }
    }

    func disconnect() async {
        guard !changingConnection, let old = currentProfile else { return }
        changingConnection = true
        connectionFeedback = "正在断开连接…"
        await waitForIdle()
        timer?.invalidate(); timer = nil
        ackTimer?.invalidate(); ackTimer = nil
        if !isolated { UserDefaults.standard.removeObject(forKey:RuntimeIdentity.profileKey) }
        activeToken = ""; workspace = nil; expectedDevice = nil
        resetVoiceCatalog()
        db = nil; deviceId = nil; bootstrapped = false
        dbPath = root.appendingPathComponent("notivoice.sqlite").path
        cacheDir = root.appendingPathComponent("audio-cache",isDirectory:true)
        diagURL = root.appendingPathComponent("diagnostic.log")
        try? FileManager.default.createDirectory(at:cacheDir,withIntermediateDirectories:true)
        configureCoordinator(); refreshCacheCount()
        history = []; queuedCount = 0; attentionCount = 0
        ackPending = 0; ackQuarantined = 0; lastSync = nil
        health = .unconfigured; storageFaultDetail = ""; status = "已断开"
        let retired = await retire(old)
        connectionFeedback = retired ? "已断开，重新连接请从网页发起。" : "本机已断开，请在网页撤销旧设备。"
        changingConnection = false
    }

    private func activate(_ profile: DeviceProfile, cursor: Int) throws {
        guard !connectionBusy else { throw URLError(.resourceUnavailable) }
        let next = try profile.prepare(in:root,cursor:cursor)
        let dir = root.appendingPathComponent(profile.folder)
        let cache = dir.appendingPathComponent("audio-cache",isDirectory:true)
        try FileManager.default.createDirectory(at:cache,withIntermediateDirectories:true)
        if !isolated {
            try profile.saveSecret()
            UserDefaults.standard.set(profile.id,forKey:RuntimeIdentity.profileKey)
        }
        dbPath = dir.appendingPathComponent("notivoice.sqlite").path
        cacheDir = cache
        diagURL = dir.appendingPathComponent("diagnostic.log")
        missingProfile = false
        expectedDevice = profile.id
        db = next
        deviceId = profile.id
        bootstrapped = true
        workspace = profile.base
        activeToken = profile.token
        resetVoiceCatalog()
        history = []; queuedCount = 0; attentionCount = 0
        ackPending = 0; ackQuarantined = 0; lastSync = nil
        health = .checking; storageFaultDetail = ""
        configureCoordinator()
        refreshCacheCount()
    }

    private func normalizedBase() -> String? { workspace }

    func refreshCacheCount() {
        let files=(try? FileManager.default.contentsOfDirectory(at:cacheDir,includingPropertiesForKeys:nil,options:.skipsHiddenFiles)) ?? []
        cacheCount=files.filter{$0.pathExtension=="mp3"}.count
    }

    private func trimCache(limit:Int=100) {
        let fm=FileManager.default
        let files=((try? fm.contentsOfDirectory(at:cacheDir,includingPropertiesForKeys:[.contentModificationDateKey],options:.skipsHiddenFiles)) ?? []).filter{$0.pathExtension=="mp3"}
        if files.count>limit {
            let dated=files.map{($0,(try? $0.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate) ?? Date.distantPast)}
            for (f,_) in dated.sorted(by:{$0.1<$1.1}).prefix(files.count-limit) {try? fm.removeItem(at:f)}
        }
        cacheCount=min(files.count,limit)
    }

    func clearCache() {
        let files=(try? FileManager.default.contentsOfDirectory(at:cacheDir,includingPropertiesForKeys:nil,options:.skipsHiddenFiles)) ?? []
        for f in files where f.pathExtension=="mp3" {try? FileManager.default.removeItem(at:f)}
        cacheCount=0; status="语音缓存已清除"
    }

    // 配置串行播放调度器：在此快照当前值（在 @MainActor 上），以普通闭包注入，避免调度器串行队列访问隔离状态
    private func configureCoordinator() {
        let v1 = settings.string(forKey:"voice") ?? ""
        let v2 = settings.string(forKey:"voice2") ?? ""
        let v3 = settings.string(forKey:"voice3") ?? ""
        let extra=savedExtraVoices
        let dirPath = cacheDir.path
        let modelID = settings.string(forKey:"model") ?? FishModelPolicy.defaultModel
        let dictionary = FishDictionaryReference.read(from:settings)
        let key = isolated ? "" : (Keychain.read() ?? "")
        savedFishKey = !(isolated ? fishKey : key).trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
        let vol = Float(volume)
        let pauseOther = pauseOtherAudio
        AudioCoordinator.shared.configure(volume: vol, speed: Float(speed), pauseOtherAudio: pauseOther, fishKey: key, model: modelID,
            dictionaryID:dictionary.id,dictionaryVersionID:dictionary.version,
            resolveVoiceID: { slot in
                VoiceCatalog.reference(slot,legacy:[v1,v2,v3],extra:extra)
            },
            cacheDirPath: dirPath, trimLimit: 100)
    }

    func saveSelectedFreeModelOnly() {
        guard let selected=selectedFreeModel else { saveFeedback="请选择明确的免费模型；未保存"; return }
        guard !speaking, !draining, !testingSynthesis, !detectingModels else { saveFeedback="正在处理语音，请结束后再保存模型"; return }
        let previous=settings.object(forKey:"model")
        settings.set(selected,forKey:"model")
        guard settings.string(forKey:"model")==selected, AudioCoordinator.shared.applyFreeModel(selected) else {
            if let previous { settings.set(previous,forKey:"model") } else { settings.removeObject(forKey:"model") }
            saveFeedback="模型保存失败，原配置保留";return
        }
        model=selected
        saveFeedback="已保存所选免费模型 ✓（其它设置不变）"
    }

    func save() {
        let pronunciation: FishDictionaryReference?
        do {
            _ = try FishModelPolicy.effective(model)
            for voiceID in [voice,voice2,voice3]+Array(extraVoiceRefs.values) { _ = try FishSpeechPlan.normalizedVoice(voiceID) }
            pronunciation = try FishDictionaryReference.parse(id:dictionaryID,version:dictionaryVersionID)
        } catch { saveFeedback = error.localizedDescription; return }
        guard !scheduleOn || (PlaybackPolicy.validTime(start) && PlaybackPolicy.validTime(end)) else { saveFeedback = "时间须为 HH:mm"; return }
        // Avoid partial setting changes on Keychain failure. Tests never touch real Keychain/settings.
        if !isolated && !Keychain.write(fishKey.trimmingCharacters(in:.whitespacesAndNewlines)) {
            saveFeedback = "语音密钥保存失败，请检查钥匙串权限"; return
        }
        for (k,v) in ["model":model,"voice":voice,"voice2":voice2,"voice3":voice3,"start":start,"end":end] {settings.set(v,forKey:k)}
        FishDictionaryReference.write(pronunciation,to:settings)
        dictionaryID = pronunciation?.id ?? ""
        dictionaryVersionID = pronunciation?.version ?? ""
        if voiceCatalog.mode != "catalog" {settings.set(min(max(defaultVoiceSlot,1),3),forKey:"defaultVoiceSlot")}
        settings.set(Dictionary(uniqueKeysWithValues:extraVoiceRefs.filter{(4...VoiceCatalog.maxSlot).contains($0.key)}.map{(String($0.key),$0.value)}),forKey:extraVoiceKey)
        lastVoiceAnnouncement=nil;lastVoiceAttempt=nil
        settings.set(max(3,interval),forKey:"interval")
        settings.set(scheduleOn,forKey:"scheduleOn")
        settings.set(holidayChina,forKey:"holidayChina")
        settings.set(holidayUS,forKey:"holidayUS")
        settings.set(holidayNYSE,forKey:"holidayNYSE")
        if !holidayKinds.isEmpty {refreshHolidayIfNeeded(force:true)} else {holidayStatus="假期日历未启用"}
        settings.set(enabled,forKey:"enabled")
        settings.set(speed,forKey:"speed")
        settings.set(followFocus,forKey:"followFocus")
        settings.set(volume,forKey:"volume")
        settings.set(pauseOtherAudio,forKey:"pauseOtherAudio")
        configureCoordinator()
        if !isolated {
            if #available(macOS 13.0, *) {
                do { if launchAtLogin && SMAppService.mainApp.status != .enabled {try SMAppService.mainApp.register()} else if !launchAtLogin && SMAppService.mainApp.status == .enabled {try SMAppService.mainApp.unregister()} }
                catch {saveFeedback="开机启动设置失败，请检查系统设置"; resetTimer();return}
            }
            resetTimer()
        }
        saveFeedback = "设置已保存 ✓"
        Task { try? await Task.sleep(nanoseconds:3_000_000_000); if saveFeedback == "设置已保存 ✓" { saveFeedback = "" } }
    }

    func resetTimer() {
        // P1-D：存储故障时彻底停掉轮询/ACK 定时器与立即触发的任务
        guard storageOK else {
            timer?.invalidate(); timer = nil
            ackTimer?.invalidate(); ackTimer = nil
            return
        }
        timer?.invalidate()
        timer=Timer.scheduledTimer(withTimeInterval:TimeInterval(max(3,interval)),repeats:true){[weak self] _ in Task { @MainActor in await self?.poll() }}
        Task { await poll() }
        // ACK 重试定时器（T05：网络恢复后持续补发）
        ackTimer?.invalidate()
        ackTimer=Timer.scheduledTimer(withTimeInterval:5,repeats:true){[weak self] _ in Task { @MainActor in await self?.flushAcks() }}
        Task { await flushAcks() }
    }

    func toggle() {enabled.toggle();UserDefaults.standard.set(enabled,forKey:"enabled");if enabled {health = .checking;Task {await poll()}} else {health = .paused;status="已暂停"}}

    // MARK: - 拉取（与本地落库同一事务；GET 不写服务端 fetched_at）
    func poll() async {
        guard !polling, !changingConnection else{return}
        guard !activeToken.isEmpty else { health = .unconfigured; return }
        if health == .storageFault { return }          // FIX-03：存储故障期间不拉取、不推进游标
        guard let db = db, let devId = deviceId else { health = .storageFault; status = "本地数据库不可用"; return }
        if isQuiet {
            do { try db.setState("quietThrough",String(clock().timeIntervalSince1970)); try db.silenceQueued(); try loadHistoryFromDB() }
            catch { enterStorageFault("静音状态保存失败",error); return }
            AudioCoordinator.shared.stopAutomaticIfMuted()
        }
        if !enabled {health = .paused;status="已暂停";return}
        // 静音只限制音频，不限制正常接收、持久化和回执。
        refreshHolidayIfNeeded()
        guard let base = normalizedBase(), var components = URLComponents(string: base) else { health = .unconfigured; status = "请检查网站地址，远程连接需 HTTPS"; return }
        components.path="/api/notifications"
        polling=true;defer{polling=false}
        do {
            var cursor = try db.readCursor()          // FIX-01：游标读取失败即存储故障，不得静默归零重拉
            for _ in 0..<40 {
                if changingConnection { return }
                components.queryItems=[URLQueryItem(name:"after",value:String(cursor)),URLQueryItem(name:"limit",value:"50")]
                guard let url=components.url else {throw URLError(.badURL)}
                var req=URLRequest(url:url);req.timeoutInterval=12
                req.setValue("Bearer \(activeToken.trimmingCharacters(in:.whitespacesAndNewlines))",forHTTPHeaderField:"Authorization")
                req.setValue("1",forHTTPHeaderField:"X-NotiVoice-Voice-Catalog")
                let (data,response)=try await transport.data(for:req)
                let code=(response as? HTTPURLResponse)?.statusCode ?? 0
                guard code==200 else {
                    if code == 401 { health = .invalidToken; status = "连接已失效，请在网页重新点击「连接 Mac」" }
                    throw URLError(.badServerResponse)
                }
                let feed=try JSONDecoder().decode(Feed.self,from:data)
                if let catalog=feed.voice_catalog {
                    if catalog.valid { await announceVoiceCatalogIfNeeded(catalog) }
                    else {voiceCatalogIssue="音色目录校验失败；保留已核配置，扩展音色不得使用无效映射。"}
                }
                guard feed.messages.allSatisfy({VoiceCatalog.validSlot($0.voice_slot ?? defaultVoiceSlot)}) else{throw URLError(.badServerResponse)}
                if !bootstrapped {
                    // 首次同步只建立基线，不播放历史；分页推进 cursor（FIX-01：写入 checked，失败上抛）
                    cursor=feed.next_cursor
                    try db.setCursor(cursor)
                    if !feed.has_more || feed.messages.isEmpty {
                        bootstrapped=true
                        try db.setState("bootstrapped","1")
                        status="首次同步完成（不播放历史）";break
                    }
                    continue
                }
                lastSync = Date()
                if feed.messages.isEmpty {break}
                let msgs = feed.messages.map { m -> IncomingMessage in
                    let t = m.text.isEmpty ? (m.content ?? m.title ?? "") : m.text
                    return IncomingMessage(seq:m.seq, id:m.id, title:m.title ?? m.text, content:m.content ?? m.text,
                                          text:t, priority:m.priority ?? "normal", voiceSlot:m.voice_slot ?? defaultVoiceSlot, createdAt:m.created_at)
                }
                let acks = msgs.map { (messageId:$0.id, status:"received", eventId:UUID().uuidString) }
                // 同一事务：入库 + 建待播任务 + 推进 cursor + 建 received 回执（T03：崩溃可恢复）
                let cutoff = Double(try db.getState("quietThrough") ?? "") ?? 0
                let skipped = Set(msgs.compactMap { m -> String? in
                    guard let date=HolidayBook.parseMessageDate(m.createdAt) else{return nil}
                    return date.timeIntervalSince1970<=cutoff || scheduledMute(at:date) != nil ? m.id:nil
                })
                let silentNow=isQuiet
                _ = try db.storePageAndAcks(msgs, newCursor: feed.next_cursor, acks: acks, deviceId: devId, silent:silentNow, skipped:skipped)
                if silentNow || !skipped.isEmpty {try loadHistoryFromDB()}
                cursor = feed.next_cursor
                lastSync = Date()
                if !feed.has_more {break}
            }
            if bootstrapped { Task { await drain() }; Task { await flushAcks() } }
            await updateReliability()
            if health != .storageFault && health != .playing { health = isQuiet ? .offHours : .ok }
            if health != .playing { status = muteReason.map{"静音中（\($0)） · 通知正常接收"} ?? (queuedCount > 0 ? "已连接 · 待播 \(queuedCount) 条" : "已连接 · 暂无待播消息") }
        }catch{
            if let nv = error as? NVError {
                enterStorageFault("拉取过程持久化失败", nv)   // FIX-01/03：存储错误不得伪装成网络错误
                return
            }
            if health != .invalidToken && health != .storageFault { health = .unreachable }
            if !status.hasPrefix("连接已失效") {status="连接失败：\(error.localizedDescription)"}
        }
    }

    // MARK: - 自动播放（串行调度器；失败指数退避不丢弃；超阈值转 needs_attention）
    private func drain() async {
        guard !draining else{return};draining=true;defer{draining=false}
        guard let db = db, let devId = deviceId else { return }   // FIX-03：存储故障期间不播报
        while !changingConnection && enabled && health != .storageFault {
            if isQuiet {
                do { try db.silenceQueued(); try loadHistoryFromDB() } catch { enterStorageFault("静音状态保存失败",error) }
                break
            }
            let jobsList: [PlaybackJob]
            do { jobsList = try db.dueJobs() }
            catch { enterStorageFault("任务读取失败", error); return }
            guard let first = jobsList.first else { break }
            let slot=first.voiceSlot
            if !VoiceCatalog.validSlot(slot) || !voiceReady(slot) {
                // Do not synthesize a substitute voice or mark it played. Preserve received/history.
                do { try db.markFailed(first.messageId,error:"本机音色 #\(slot) 尚未配置",threshold:1) }
                catch { enterStorageFault("音色配置标记失败",error);return }
                addHistory(id:first.messageId,text:first.text,result:"音色 #\(slot) 尚未配置 · 待处理",voiceSlot:slot,engine:"none")
                continue
            }
            do { try db.markPlaying(first.messageId) }
            catch { enterStorageFault("标记播放中失败", error); return }
            health = .playing
            status="正在播报：\(first.text.prefix(20))"
            var fishEvidence: FishSpeechDiagnostic?
            var suppressed=false
            let allowed = { [weak self] () -> Bool in
                if self?.isQuiet != false {suppressed=true}
                return !suppressed
            }
            let ok:Bool
            if let automaticPlayer {ok = allowed() ? await automaticPlayer(first.text,slot):false}
            else {ok=await AudioCoordinator.shared.speak(text:first.text,slot:slot,diagnostic:{fishEvidence=$0},allowed:allowed)}
            if ok {
                // FIX-02：completed 与 played 回执同一事务，同生同灭；eventId 持久化于 Outbox，重试复用原 ID
                do { _ = try db.completeAndEnqueuePlayed(first.messageId, deviceId: devId) }
                catch { enterStorageFault("播放完成落库失败", error); return }
                addHistory(id:first.messageId,text:first.text,result:"已播放 · 音色 #\(slot) · \(AudioCoordinator.shared.engine)",voiceSlot:slot,engine:AudioCoordinator.shared.engine)
                if let fishEvidence { logDiagnostic(fishEvidence.safeLine) }
                await flushAcks()
            } else if suppressed || isQuiet {
                do {try db.markSilent(first.messageId);try loadHistoryFromDB()}
                catch {enterStorageFault("静音状态保存失败",error);return}
            } else {
                do { try db.markFailed(first.messageId, error:"Fish 与系统 TTS 均失败", threshold:3) }
                catch { enterStorageFault("失败标记落库失败", error); return }
                addHistory(id:first.messageId,text:first.text,result:"播放失败",voiceSlot:slot,engine:"none")
                if let fishEvidence { logDiagnostic(fishEvidence.safeLine) }
                status="有消息播放失败，可在记录中重播"
            }
        }
        await updateReliability()
        if health == .playing { health = isQuiet ? .offHours : .ok }
    }

    // MARK: - ACK Outbox 重试（T05：失败持续重试，不改变本地已播放事实）
    func flushAcks() async {
        guard !changingConnection, !flushing else {return};flushing=true;defer{flushing=false}
        guard storageOK, let db = db else { return }                // P1-D：故障态不发 ACK
        let rows: [AckRow]
        do { rows = try db.undeliveredAcks() }
        catch { enterStorageFault("ACK Outbox 读取失败", error); return }
        for row in rows {
            if changingConnection { break }
            let outcome = await postReceipt(row)
            do {
                switch outcome {
                case .delivered:
                    try db.markAckDelivered(row.eventId)
                case .retry:
                    try db.bumpAckAttempt(row.eventId, nextRetryAt: Date().timeIntervalSince1970 + 15)
                case .quarantine(let reason):
                    // P1-A：409/404 落库隔离，保留未送达状态，等待人工检查，绝不标记 delivered
                    try db.quarantineAck(row.eventId, reason: reason)
                }
            } catch { enterStorageFault("ACK 状态更新失败", error); return }
        }
        await updateReliability()
    }

    private func postReceipt(_ row: AckRow) async -> AckOutcome {
        guard let base=normalizedBase(), var comps=URLComponents(string:base) else {return .retry}
        comps.path="/api/notifications/ack"
        guard let url=comps.url else {return .retry}
        var req=URLRequest(url:url);req.httpMethod="POST";req.timeoutInterval=10
        req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        req.setValue("Bearer \(activeToken.trimmingCharacters(in:.whitespacesAndNewlines))",forHTTPHeaderField:"Authorization")
        req.httpBody=try? JSONSerialization.data(withJSONObject:["device_id":row.deviceId,"message_id":row.messageId,"status":row.status,"event_id":row.eventId])
        do {
            let (data,res) = try await transport.data(for:req)
            let code = (res as? HTTPURLResponse)?.statusCode ?? 0
            return AckClassifier.classify(statusCode: code, body: data)
        } catch {
            return .retry   // 超时 / 网络断开：保留在 Outbox 继续重试
        }
    }

    func retryAttentionAll() {
        guard !isQuiet else {status="静音中，取消静音后可手动重试";return}
        guard let db = db else { return }
        do {
            for j in try db.needAttentionJobs() { try db.retryAttention(j.messageId) }
        } catch { enterStorageFault("人工重试落库失败", error); return }
        Task { await drain() }
    }

    /// P1-A：人工检查后解除隔离并重发；隔离本身不会被自动重试吞掉
    func unquarantineAcksUI() {
        guard storageOK, let db = db else { return }
        do {
            let n = try db.unquarantineAcks()
            status = "已解除 \(n) 条异常回执隔离，将重新发送"
            Task { @MainActor in await self.flushAcks(); await self.updateReliability() }
        } catch { enterStorageFault("解除回执隔离失败", error) }
    }

    private func updateReliability() async {
        guard let db = db else { return }
        // UI 计数为展示性读取：失败保持上一拍数值（控制流读取已在 poll/drain/flushAcks 中严格校验）
        let q=(try? db.dueJobs().count) ?? queuedCount
        let a=(try? db.needAttentionJobs().count) ?? attentionCount
        let ack=(try? db.pendingAckCount()) ?? ackPending
        let aq=(try? db.quarantinedAckCount()) ?? ackQuarantined
        queuedCount=q; attentionCount=a; ackPending=ack; ackQuarantined=aq
    }

    // MARK: - 手动重播 / 测试语音（同样走串行调度器，T11 不互相抢占）
    func replay(_ h:HistoryItem) {
        guard !speaking, !isQuiet else { status="静音中，取消静音后可手动重播";return }; speaking = true
        Task {
            defer { speaking = false }
            let slot=h.voiceSlot ?? defaultVoiceSlot
            guard VoiceCatalog.validSlot(slot),voiceReady(slot) else{status="本机音色未配置，不能重播";return}
            var fishEvidence: FishSpeechDiagnostic?
            let ok=await AudioCoordinator.shared.speak(text:h.text,slot:slot,diagnostic:{ fishEvidence=$0 })
            if let fishEvidence { logDiagnostic(fishEvidence.safeLine) }
            status=ok ? "重播完成 · 音色 #\(slot)" : "重播失败"
        }
    }
    func testVoice(text:String,slot:Int) {
        guard !speaking, !testingSynthesis else { return }
        guard VoiceCatalog.validSlot(slot),slot<=3 || (!fishKey.isEmpty && !VoiceCatalog.reference(slot,legacy:[],extra:extraVoiceRefs).isEmpty) else {status="请先配置本机音色";return}
        let key = fishKey.trimmingCharacters(in:.whitespacesAndNewlines)
        if !key.isEmpty {
            do {
                _ = try FishModelPolicy.effective(model)
                let sample = VoiceSample(key:fishKey,model:model,voices:[voice,voice2,voice3],speed:Float(speed),volume:Float(volume),extraVoices:extraVoiceRefs)
                _ = try FishSpeechPlan.normalizedVoice(sample.voice(slot))
                _ = try FishDictionaryReference.parse(id:dictionaryID,version:dictionaryVersionID)
            } catch { status = error.localizedDescription; return }
        }
        speaking = true
        let sample = VoiceSample(key:fishKey,model:model,voices:[voice,voice2,voice3],speed:Float(speed),volume:Float(volume),
            dictionaryID:dictionaryID,dictionaryVersionID:dictionaryVersionID,extraVoices:extraVoiceRefs)
        Task {
            defer { speaking = false }
            let ok: Bool
            var fishEvidence: FishSpeechDiagnostic?
            if let previewPlayer { ok = await previewPlayer(text,slot,sample) }
            else { ok = await AudioCoordinator.shared.speak(text:text,slot:slot,sample:sample,diagnostic:{ fishEvidence=$0 }) }
            if let fishEvidence { logDiagnostic(fishEvidence.safeLine) }
            refreshCacheCount()
            status = ok ? "试听完成 · " + AudioCoordinator.shared.engine : "试听失败"
        }
    }

    func addHistory(id:String,text:String,result:String,voiceSlot:Int?=nil,engine:String) {
        let attempt=UUID().uuidString
        let item=HistoryItem(id:attempt,text:text,timestamp:Date(),result:result,voiceSlot:voiceSlot)
        history.insert(item,at:0)
        if history.count>500 {history=Array(history.prefix(500))}
        // FIX-01：历史写入 checked。历史属审计信息：失败不中断投递，但必须暴露而不是吞掉。
        guard let db = db else { return }
        do { try db.insertHistory(id:attempt, messageId:id, action:"auto", engine:engine, result:result, text:text) }
        catch {
            appendDiag("历史写入失败：\(describe(error))")
            if !status.hasPrefix("本地数据库故障") { status = "已播放，但历史记录写入失败（详见诊断日志）" }
        }
    }

    private func appendDiag(_ line: String) {
        let stamped = "\(DisplayClock.shared.logStamp()) \(line)\n"
        if let h = FileHandle(forWritingAtPath: diagURL.path) { h.seekToEndOfFile(); h.write(stamped.data(using:.utf8)!); try? h.close() }
        else { try? stamped.data(using:.utf8)?.write(to: diagURL) }
    }

    func clearHistory() {
        history=[]; status="已播放记录已清空"
        // 仅清空内存与展示；持久化播放历史保留（审计）
    }

    // MARK: - Explicit no-play, single free synthesis diagnostic
    static let synthesisProbeText = "这是一段语音合成测速，仅用于检测速度。"
    func testSynthesisOnly() async {
        guard !testingSynthesis, !detectingModels else { return }
        synthesisDiagnostic = nil
        guard !speaking, !draining else { synthesisTestStatus="当前正在播报，请结束后再测"; return }
        let key=fishKey.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !key.isEmpty else { synthesisTestStatus="请先填入 Fish Audio API Key"; return }
        do {
            guard let selected=selectedFreeModel else {
                synthesisTestStatus="仅测合成只允许当前明确选择的免费模型；不自动换模型，不发付费请求"; return
            }
            let slot=min(max(defaultVoiceSlot,1),3)
            let sample=VoiceSample(key:key,model:selected,voices:[voice,voice2,voice3],speed:Float(speed),volume:Float(volume))
            let plan=try FishSpeechPlan.make(text:Self.synthesisProbeText,rawModel:selected,voice:sample.voice(slot),key:key,
                dictionaryID:dictionaryID,versionID:dictionaryVersionID)
            testingSynthesis=true; defer { testingSynthesis=false }
            synthesisTestStatus="正在仅测合成 · \(selected) · 音色 #\(slot) · 不播放"
            let result=await plan.fetch(using:transport,observeFirstBody:true)
            synthesisDiagnostic=result.diagnostic
            synthesisTestStatus=(result.data != nil ? "合成验证成功（未播放）" : "合成未验证成功（未播放）") + " · \(selected) · " + result.diagnostic.safeLine
            logDiagnostic(result.diagnostic.safeLine)
            // Intentionally discard audio. No cache, system speech, playback
            // history, queue, message ID, ACK or settings/model writes here.
        } catch let error as FishSpeechConfigurationError { synthesisTestStatus=error.errorDescription ?? "配置无效；未提交" }
          catch { synthesisTestStatus="配置无效；未提交" }
    }

    // MARK: - Fish 模型探测
    func detectModels() async {
        guard !detectingModels, !testingSynthesis else {return}
        let key=fishKey.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !key.isEmpty else {modelDetectStatus="请先填入 Fish Audio API Key";return}
        guard let selected=selectedFreeModel,
              let option=FishModelOption.candidates.first(where: { $0.id == selected && $0.isFree }) else {
            modelDetectStatus="请先选择一个已列出的免费模型；不自动选择或探测其它模型"; return
        }
        detectingModels = true; defer {detectingModels=false}
        modelDetectStatus = "正在检测 \(selected)…"
        do {
            // One explicit selected free model with current voice/dictionary.
            // A checked MP3 with exact free rate-scope verifies this one response,
            // not current availability of the other model or billing guarantees.
            let slot=min(max(defaultVoiceSlot,1),3)
            let sample=VoiceSample(key:key,model:selected,voices:[voice,voice2,voice3],speed:Float(speed),volume:Float(volume))
            let plan=try FishSpeechPlan.make(text:"测试",rawModel:selected,voice:sample.voice(slot),key:key,
                dictionaryID:dictionaryID,versionID:dictionaryVersionID)
            let fetch=await plan.fetch(using:transport)
            let code=fetch.diagnostic.httpStatus
            logDiagnostic(fetch.diagnostic.safeLine)
            detectedModels.removeAll(where:{$0.id==selected})
            if fetch.data != nil {
                detectedModels.append(option)
                modelDetectStatus="\(selected) 检测成功（免费作用域匹配）；未探测其它模型"
            } else {
                modelDetectStatus=(code==401 ? "API Key 无效（401），请检查密钥" :
                    (code==200 && fetch.diagnostic.kind != .freeScopeUnverified ? "免费模型响应不是可解码 MP3（HTTP 200），未检测为可用；未进行付费探测" : "\(selected) 当前未验证成功；未进行其它模型探测")) + " · " + fetch.diagnostic.safeLine
            }
            let verified=FishModelPolicy.freeProbeModels.filter { id in detectedModels.contains(where:{$0.id==id}) }
            if verified.isEmpty {settings.removeObject(forKey:FishModelPolicy.detectedScopeKey)}
            else {settings.set(verified,forKey:FishModelPolicy.detectedScopeKey)}
            // Preserve old release cache key for rollback; never treat as proof.
        } catch { modelDetectStatus="当前模型配置无效，未提交；未进行其它模型探测" }
    }

    private func logDiagnostic(_ line:String) {
        let prev=(try? String(contentsOf:diagURL,encoding:.utf8)) ?? ""
        let next=String((prev + "\(DisplayClock.shared.logStamp()) \(line)\n").suffix(20000))
        try? next.write(to:diagURL,atomically:true,encoding:.utf8)
    }
}

// MARK: - Fish Audio Keychain
enum Keychain {
    static let fishService=RuntimeIdentity.service + ".fish"
    static func read()->String? { read(service:fishService) }
    static func write(_ s:String) -> Bool { write(service:fishService, s) }
    private static func read(service:String)->String? {
        let q:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,kSecReturnData as String:true,kSecMatchLimit as String:kSecMatchLimitOne]
        var out:CFTypeRef?;guard SecItemCopyMatching(q as CFDictionary,&out)==errSecSuccess,let data=out as? Data else{return nil};return String(data:data,encoding:.utf8)
    }
    @discardableResult private static func write(service:String,_ s:String) -> Bool {
        let q:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service]
        if s.isEmpty {
            let rc = SecItemDelete(q as CFDictionary)
            return rc == errSecSuccess || rc == errSecItemNotFound
        }
        let data = [kSecValueData as String:Data(s.utf8)]
        let updated = SecItemUpdate(q as CFDictionary,data as CFDictionary)
        if updated == errSecItemNotFound { return SecItemAdd(q.merging(data){_,v in v} as CFDictionary,nil) == errSecSuccess }
        return updated == errSecSuccess
    }
}

// MARK: - UI
struct MenuPanel:View {
    @ObservedObject var store:VoiceStore
    @Environment(\.openWindow) private var openWindow
    @State private var showClearConfirm = false
    private let buildVersion:BuildVersion
    init(store:VoiceStore,buildVersion:BuildVersion = .current){
        self.store=store;self.buildVersion=buildVersion
    }

    // 动态使下拉窗口整体高度达到当前屏幕可见高度的 50% 左右
    private var panelWidth: CGFloat {
        let screenW = NSScreen.main?.visibleFrame.width ?? 1440
        return min(max(screenW * 0.28, 420), 520)
    }
    private var historyScrollHeight: CGFloat {
        let screenH = NSScreen.main?.visibleFrame.height ?? 900
        // 面板整体占屏幕高度约 52%，扣除顶部标题栏、底部状态栏与操作栏约 230pt
        let targetTotal = max(screenH * 0.52, 480)
        return max(targetTotal - 230, 260)
    }

    var body:some View {
        VStack(alignment:.leading,spacing:0) {
            HStack(spacing:10) {
                Image(systemName:"waveform.circle.fill").font(.system(size:34)).foregroundStyle(.blue)
                VStack(alignment:.leading,spacing:2){Text("Noti Voice").font(.headline);HStack(spacing:5){Circle().fill(store.statusDot).frame(width:7,height:7);Text(store.statusLine).font(.caption).foregroundStyle(.secondary)}}
                Spacer()
                Button {NSApp.activate(ignoringOtherApps:true);openWindow(id:"settings")} label:{Image(systemName:"gearshape").font(.system(size:18))}.buttonStyle(.plain).help("打开设置")
            }.padding(16)
            if store.health == .unconfigured || store.health == .invalidToken {
                Button("如何连接 Mac？") {
                    NSApp.activate(ignoringOtherApps:true)
                    openWindow(id:"settings")
                }.buttonStyle(.borderedProminent).padding(.bottom,12)
            }
            if store.health == .storageFault {
                VStack(alignment:.leading,spacing:6) {
                    Text("本地数据库故障，可靠投递已暂停（不拉取、不播报、不发回执）").font(.caption).bold().foregroundStyle(.red)
                    Text(store.storageFaultDetail).font(.caption2).foregroundStyle(.secondary).lineLimit(3)
                    Button("重新连接数据库") { store.retryStorage() }.font(.caption).controlSize(.small)
                }.padding(.horizontal,16).padding(.vertical,10).frame(maxWidth:.infinity,alignment:.leading)
                Divider()
            }
            if store.ackQuarantined > 0 {
                HStack(spacing:8) {
                    Image(systemName:"exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange)
                    Text("\(store.ackQuarantined) 条回执被隔离（409/404），未标记送达，需人工检查").font(.caption2).foregroundStyle(.orange)
                    Spacer()
                    Button("解除隔离并重试"){store.unquarantineAcksUI()}.font(.caption2).controlSize(.small)
                }.padding(.horizontal,16).padding(.vertical,8)
                Divider()
            }
            Divider()
            HStack(spacing:8) {Text("通知记录").font(.subheadline).bold();Spacer();if showClearConfirm {Button("取消"){showClearConfirm=false}.font(.caption).foregroundStyle(.secondary);Button{store.clearHistory();showClearConfirm=false}label:{Text("确认清空").font(.caption).bold()}.foregroundStyle(.red)}else{Button("清空记录"){showClearConfirm=true}.font(.caption).foregroundStyle(.secondary)};Text("\(store.history.filter{DisplayClock.shared.calendar.isDateInToday($0.timestamp) && $0.result.hasPrefix("已播放")}.count) 条（今日成功）").font(.caption).foregroundStyle(.secondary)}.padding(.horizontal,16).padding(.vertical,10)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing:0) {
                        Color.clear.frame(height: 0).id("HISTORY_TOP")
                        if store.history.isEmpty {VStack(spacing:8){Image(systemName:"waveform").font(.system(size:28)).foregroundStyle(.secondary);Text("暂无播放记录").font(.subheadline).foregroundStyle(.secondary);Text("首次同步只建立基线，新消息会自动播报").font(.caption).foregroundStyle(.secondary)}.frame(maxWidth:.infinity).padding(.vertical,48)}
                        ForEach(store.history) { h in
                            HStack(alignment:.top,spacing:10) {
                                Button {store.replay(h)} label:{Image(systemName:"play.circle.fill").font(.system(size:25)).foregroundStyle(.blue)}.buttonStyle(.plain).help("重播")
                                VStack(alignment:.leading,spacing:4){Text(h.text).font(.system(size:15)).fixedSize(horizontal:false,vertical:true);Text(h.result).font(.caption2).foregroundStyle(h.result.hasPrefix("已播放") ? Color.green : (h.result.contains("失败") ? Color.orange : Color.secondary))}
                                Spacer(minLength:4)
                                Text(DisplayClock.shared.time(h.timestamp)).font(.caption2).foregroundStyle(.secondary).help(DisplayClock.shared.label)
                            }.padding(.horizontal,16).padding(.vertical,11).id(h.id)
                            Divider().padding(.leading,48)
                        }
                    }
                }
                .frame(height: historyScrollHeight)
                .onAppear {
                    scrollToLatest(proxy: proxy, animated: false)
                }
                .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in
                    scrollToLatest(proxy: proxy, animated: false)
                }
                .onChange(of: store.history.first?.id) { _ in
                    scrollToLatest(proxy: proxy, animated: true)
                }
                .onChange(of: store.history.count) { _ in
                    scrollToLatest(proxy: proxy, animated: true)
                }
            }
            Divider()
            // 可靠性状态（V1.1）
            HStack(spacing:6) {
                ReliChip(label:"待播", value:store.queuedCount, color:.blue)
                ReliChip(label:"失败待处理", value:store.attentionCount, color:.orange)
                ReliChip(label:"ACK待发", value:store.ackPending, color:.purple)
                if let ls=store.lastSync { Text("最近同步 \(DisplayClock.shared.time(ls))").font(.caption2).foregroundStyle(.secondary) }
                if store.attentionCount>0 { Button("重试"){store.retryAttentionAll()}.font(.caption).foregroundStyle(.orange) }
            }.padding(.horizontal,16).padding(.vertical,8)
            Divider()
            Text(store.status).font(.caption).foregroundStyle(.secondary).lineLimit(2).padding(.horizontal,16).padding(.vertical,9)
            Divider()
            HStack {
                Button {store.toggle()} label:{Label(store.enabled ? "暂停接收" : "恢复接收",systemImage:store.enabled ? "pause.circle" : "play.circle")}
                Spacer()
                Button(store.muted ? "取消静音":"静音"){store.muted.toggle()}
                Button("立即检查") {Task {await store.poll()}}
            }.buttonStyle(.borderless).padding(.horizontal,16).padding(.vertical,12)
            Divider()
            HStack {
                Button {NSApp.terminate(nil)} label:{Label("退出 Noti Voice",systemImage:"power")}.buttonStyle(.borderless)
                Spacer()
                Text(buildVersion.menuLabel).font(.caption.monospacedDigit()).foregroundStyle(.secondary).help(buildVersion.stamp)
            }.padding(13)
        }.frame(width: panelWidth).background(Color(nsColor:.windowBackgroundColor))
    }

    private func scrollToLatest(proxy: ScrollViewProxy, animated: Bool) {
        let targetID = store.history.first?.id ?? "HISTORY_TOP"
        if animated {
            withAnimation(.easeOut(duration: 0.2)) {
                proxy.scrollTo(targetID, anchor: .top)
            }
        } else {
            proxy.scrollTo(targetID, anchor: .top)
        }
    }
}

struct ReliChip: View {
    let label:String; let value:Int; let color:Color
    var body: some View {
        HStack(spacing:3){ Text(label).font(.caption2); Text("\(value)").font(.caption2.bold()).foregroundStyle(value>0 ? color : .secondary) }
            .padding(.horizontal,7).padding(.vertical,3).background(color.opacity(value>0 ? 0.12 : 0.05)).cornerRadius(7)
    }
}

struct SettingsWindow:View {
    @ObservedObject var store:VoiceStore
    @State private var tab="general"
    @State private var copiedVersion=false
    @State private var confirmProbe=false
    @State private var confirmSynthesisOnly=false
    // Same actual runtime metadata as menu; details stay here for easy copy.
    private var appVersion:String { BuildVersion.current.version }
    private var buildStamp:String { BuildVersion.current.stamp }
    var body:some View {
        NavigationSplitView {
            List(selection:$tab) {
                Label("通用设置",systemImage:"gearshape").tag("general")
                Label("语音设置",systemImage:"waveform").tag("voice")
                Label("静音",systemImage:"speaker.slash").tag("schedule")
                Label("同步与诊断",systemImage:"arrow.triangle.2.circlepath").tag("sync")
                Label("关于",systemImage:"info.circle").tag("about")
            }.navigationTitle("Noti Voice").listStyle(.sidebar).frame(minWidth:170)
        } detail: {
            VStack(alignment:.leading,spacing:18) {
                Text(["general":"通用设置","voice":"语音设置","schedule":"静音","sync":"同步与诊断","about":"关于"][tab] ?? "设置").font(.title2).bold()
                Divider()
                ScrollView {
                VStack(alignment:.leading,spacing:16) {
                if tab=="general" {
                    DeviceConnectionView(store:store)
                    Toggle("开机自动启动",isOn:$store.launchAtLogin)
                } else if tab=="sync" {
                    HStack {Text("轮询间隔");Spacer();Picker("",selection:$store.interval){ForEach([3,5,10,15,30,60],id:\.self){Text("\($0) 秒").tag($0)}}.frame(width:145)}
                    SyncOverview(store:store)
                } else if tab=="voice" {
                    VStack(alignment:.leading,spacing:7){Text("Fish Audio API Key");SecureField("输入 API Key",text:$store.fishKey).textFieldStyle(.roundedBorder)}
                    HStack(spacing:10) {
                        Button {confirmProbe=true} label:{Label("检测所选免费模型",systemImage:"magnifyingglass")}
                            .confirmationDialog("只向当前所选免费模型发送一次测试请求（使用当前音色及词典，受公平使用限制），不会探测其它模型。",isPresented:$confirmProbe) {
                                Button("继续检测"){Task {await store.detectModels()}}
                                Button("取消",role:.cancel){}
                            }
                            .disabled(store.detectingModels || store.testingSynthesis || store.fishKey.isEmpty || store.selectedFreeModel == nil)
                        if store.detectingModels {ProgressView().scaleEffect(0.7)}
                        Text(store.modelDetectStatus).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                    VStack(alignment:.leading,spacing:5) {
                        Text("候选模型 · 点击选择，费用与可用性以账户为准").font(.caption).bold()
                        ForEach(FishModelOption.candidates) { option in
                            Button {store.model=option.id} label:{
                                HStack(spacing:7) {
                                    Image(systemName:store.model==option.id ? "checkmark.circle.fill" : "circle").foregroundStyle(.blue)
                                    Text(option.id).font(.system(size:11,design:.monospaced))

                                    if option.isFree { Text("免费").font(.caption2).foregroundStyle(.green) }
                                    if option.isDeprecated {Text(option.isFree ? "旧版" : "已弃用").font(.caption2).foregroundStyle(.orange)}
                                    if !store.detectedModels.isEmpty {
                                        if store.detectedModels.contains(where:{$0.id==option.id}) {Text("上次已核").font(.caption2).foregroundStyle(.green)}
                                        else if !option.isFree && !option.isDeprecated {Text("未探测 · 付费").font(.caption2).foregroundStyle(.secondary)}
                                    }
                                    Text(option.note).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                                    Spacer(minLength:0)
                                }
                            }.buttonStyle(.plain).help(option.note)
                        }
                        Text("检测只发一次所选免费模型测试，不自动换模型。未知或付费模型不会进入免费检测。上次已核不代表现在可用。").font(.caption2).foregroundStyle(.secondary)
                    }
                    VStack(alignment:.leading,spacing:7){Text("模型（Model）");TextField("s2.1-pro-free",text:$store.model).textFieldStyle(.roundedBorder)
                        HStack {Button("仅保存所选免费模型") {store.saveSelectedFreeModelOnly()}.disabled(store.selectedFreeModel == nil || store.testingSynthesis || store.detectingModels || store.speaking)
                            Text("不保存其它编辑项、不写入钥匙串").font(.caption).foregroundStyle(.secondary)}
                    }
                    if store.model.trimmingCharacters(in:.whitespacesAndNewlines) == FishModelPolicy.legacyFreeModel {
                        Text("官方仍提供旧 s2.1-pro-free，未公布关闭日期。本次发送精确旧 ID，不会自动切换 S3 或付费。").font(.caption).foregroundStyle(.secondary)
                    }
                    VStack(alignment:.leading,spacing:6) {
                        Text("音色槽位（Reference ID）").font(.subheadline).bold()
                        HStack(spacing:8){Text("#1 · "+(store.voiceSlots.first(where:{$0.slot==1})?.name ?? "音色 1")).font(.caption).foregroundStyle(.blue) .frame(minWidth:90,alignment:.leading);TextField("默认音色",text:$store.voice).textFieldStyle(.roundedBorder)}
                        HStack(spacing:8){Text("#2 · "+(store.voiceSlots.first(where:{$0.slot==2})?.name ?? "音色 2")).font(.caption) .frame(minWidth:90,alignment:.leading);TextField("留空则回退 #1",text:$store.voice2).textFieldStyle(.roundedBorder)}
                        HStack(spacing:8){Text("#3 · "+(store.voiceSlots.first(where:{$0.slot==3})?.name ?? "音色 3")).font(.caption) .frame(minWidth:90,alignment:.leading);TextField("留空则回退 #1",text:$store.voice3).textFieldStyle(.roundedBorder)}
                        ForEach(store.voiceSlots.filter{$0.slot>3}) { item in
                            HStack(spacing:8){
                                Text("#\(item.slot) · "+item.name).font(.caption).frame(minWidth:90,alignment:.leading)
                                TextField("预留 Reference ID（暂不开放）",text:Binding(get:{store.extraVoiceRefs[item.slot] ?? ""},set:{store.extraVoiceRefs[item.slot]=$0})).textFieldStyle(.roundedBorder)
                            }
                        }
                        if store.voiceCatalog.mode=="catalog" {Text("统一默认音色 #\(store.defaultVoiceSlot)（网页设置）").font(.caption)}
                        else {HStack {Text("本地备用音色");Picker("",selection:$store.defaultVoiceSlot){Text("#1").tag(1);Text("#2").tag(2);Text("#3").tag(3)}.frame(width:110)}}
                        if !store.voiceCatalogIssue.isEmpty {Text(store.voiceCatalogIssue).font(.caption).foregroundStyle(.orange)}
                        Text("音色编号和名称从网页统一目录同步。当前接口仅开放 1–3；扩展编号可预留配置，但本版不开放调用。不发送 Fish 凭据。").font(.caption2).foregroundStyle(.secondary)
                    }
                    PronunciationPreference(store:store)
                    VStack(alignment:.leading,spacing:6) {
                        HStack {
                            Button {confirmSynthesisOnly=true} label:{Label("仅测合成（不播放）",systemImage:"stopwatch")}
                                .confirmationDialog("向当前明确选定的免费模型发送一次固定无隐私测试句，使用当前默认音色及词典；不播放、不缓存、不切换其它模型。",isPresented:$confirmSynthesisOnly) {
                                    Button("开始一次测速"){Task {await store.testSynthesisOnly()}}
                                    Button("取消",role:.cancel){}
                                }
                                .disabled(store.testingSynthesis || store.detectingModels || store.fishKey.isEmpty || store.selectedFreeModel == nil)
                            if store.testingSynthesis {ProgressView().scaleEffect(0.7)}
                            Text("音色 #\(min(max(store.defaultVoiceSlot,1),3)) · \(store.selectedFreeModel ?? "请选择免费模型")").font(.caption).foregroundStyle(.secondary)
                        }
                        Text("使用当前编辑值（含未保存的音色/词典），不自动保存。首个可读取的响应体字节不代表已可播放音频；完整响应后仅验证 MP3，不播放，不触发或停止消息队列。").font(.caption2).foregroundStyle(.secondary)
                        if !store.synthesisTestStatus.isEmpty {Text(store.synthesisTestStatus).font(.caption).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)}
                    }
                    HStack(spacing:10){Text("语音缓存：\(store.cacheCount) / 100 条（重播命中缓存不再调用 API）").font(.caption);Button("清除缓存"){store.clearCache()}.font(.caption);Spacer()}
                    HStack {Text("音量");Slider(value:$store.volume,in:0...1);Text("\(Int(store.volume*100))%")}
                    if store.volume == 0 { Text("音量为零，播放时不会听到声音。").foregroundStyle(.orange) }
                    HStack {Text("语速");Slider(value:$store.speed,in:0.6...1.75,step:0.05);Text(String(format:"%.2f×",store.speed))}
                    Toggle("播报时自动暂停其他软件音频（播报结束后自动恢复）",isOn:$store.pauseOtherAudio)
                    VoicePreview(store:store)
                    if store.status.hasPrefix("Fish Audio 失败") {
                        Text("状态：\(store.status)").font(.caption).foregroundStyle(.orange).lineLimit(3)
                    } else {
                        Text("状态：\(store.status)").font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                    Text("缓存按文本、实际模型、音色及词典 ID/版本分别保存，最多 100 条；换版本自动使用新缓存。带词典的试听会重新合成，不命中旧缓存；若发音有误，核对词典并清理旧缓存。未设置 Key 或 Fish Audio 不可用时，使用 macOS 系统语音兜底。").font(.caption).foregroundStyle(.secondary)
                } else if tab=="schedule" {
                    Text("统一静音").font(.headline)
                    Text("以下任一条件满足时，只接收和保存通知，不自动播报；解除静音后不补播。").font(.callout).foregroundStyle(.secondary)
                    Toggle("手动静音",isOn:$store.muted)
                    FocusPreference(store:store)
                    Toggle("按时段静音",isOn:$store.scheduleOn)
                    Text("以下为允许播报的时间，时段之外静音。\(DisplayClock.shared.label)").font(.caption).foregroundStyle(.secondary)
                    HStack {Text("允许播报开始");Spacer();TextField("08:30",text:$store.start).frame(width:100).textFieldStyle(.roundedBorder)}
                    HStack {Text("允许播报结束");Spacer();TextField("23:00",text:$store.end).frame(width:100).textFieldStyle(.roundedBorder)}
                    Divider()
                    Text("节假日").font(.headline)
                    Toggle("中国大陆假期（含调休）",isOn:$store.holidayChina)
                    Toggle("美国联邦假日",isOn:$store.holidayUS)
                    Toggle("美股节假日休市",isOn:$store.holidayNYSE)
                    Text("中国按北京时间，美国按美东时间。非节假日周末不额外静音，早收盘日不视为全天休市。").font(.caption).foregroundStyle(.secondary)
                    Text(store.holidayStatus).font(.caption).foregroundStyle(.secondary)
                } else {
                    Label("Noti Voice V\(appVersion) · 可靠消息播报",systemImage:"waveform.circle.fill").font(.headline)
                    VStack(alignment:.leading,spacing:6) {
                        Text(buildStamp).font(.system(.caption,design:.monospaced)).textSelection(.enabled)
                        HStack(spacing:10) {
                            Button("复制版本信息") {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString("\(buildStamp) · 显示时区 \(DisplayClock.shared.label)",forType:.string)
                                copiedVersion=true
                            }.font(.caption)
                            if copiedVersion {Text("已复制，可直接贴给开发者").font(.caption2).foregroundStyle(.green)}
                            Text("以本页为准确认实际运行的版本").font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                    Text("显示时区：\(DisplayClock.shared.label) · 服务端与本地数据库保存 UTC（ISO 8601 Z）").font(.caption).foregroundStyle(.secondary)
                    Text("macOS 13+ · Apple Silicon · SwiftUI")
                    Text("自托管服务 · Fish Audio 或系统语音 · 本地 SQLite")
                    Text("本地构建 · 未经 Apple 公证。电脑休眠或系统静音时可能无法发声。").font(.caption).foregroundStyle(.secondary)
                }
                }.padding(4).frame(maxWidth:.infinity,alignment:.leading)
                }
                HStack {Spacer();if !store.saveFeedback.isEmpty{Text(store.saveFeedback).font(.caption).foregroundStyle(store.saveFeedback.contains("已保存") ? Color.green : Color.orange)};Button("保存设置") {store.save();if store.saveFeedback.contains("模型") || store.saveFeedback.contains("发音词典") || store.saveFeedback.contains("音色 ID"){tab="voice"} else if store.saveFeedback.contains("HH:mm"){tab="schedule"} }.buttonStyle(.borderedProminent)}
            }.padding(24).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
        }.frame(minWidth:720,minHeight:520)
    }
}

@main struct NotiVoiceApp:App {
    @NSApplicationDelegateAdaptor(ConnectionDelegate.self) private var connectionDelegate
    private var store: VoiceStore { connectionDelegate.store }
    var body:some Scene {
        MenuBarExtra("Noti Voice",systemImage:"waveform") {MenuPanel(store:store).task {store.startIfNeeded()}}.menuBarExtraStyle(.window)
        Window("Noti Voice 设置",id:"settings") {SettingsWindow(store:store).task {store.startIfNeeded()}}
            .defaultSize(width:760,height:550)
    }
}
