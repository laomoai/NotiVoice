import Foundation
import AVFoundation
import AppKit
import CoreAudio
import Darwin

// NotiVoice V1.1 串行播放调度器
// 唯一串行队列，持有单一 AVAudioPlayer / NSSpeechSynthesizer 实例；
// 自动播报、手动重播、测试语音统一经 speak() 入队，互不抢占同一音频对象。
// 播放完成以 delegate 回调为准（非轮询 isPlaying）——满足 T04 验收要求。
// 支持播报期间自动静音/暂停系统其他正在播放的软件声音（腾讯视频 / 爱奇艺 / Bilibili / 网易云 / QQ音乐 / YouTube 浏览器 / Apple Music / Spotify 等），播报结束后自动恢复。

final class SystemMediaInterrupter {
    static let shared = SystemMediaInterrupter()

    private let callbackQueue = DispatchQueue(label:"notivoice.coreaudio")
    private let lock = NSLock()
    private var activeSpeakCount = 0
    private var pausedSpotifyViaAppleScript = false
    private var pausedMusicViaAppleScript = false
    private var pausedBrowsers: [String] = []

    // CoreAudio Process Tap + Aggregate Device IO (确保 CATapMuted / CATapMutedWhenTapped 在读取期间 100% 静音所有其他进程)
    private var activeMuteTapID: AudioObjectID = AudioObjectID(kAudioObjectUnknown)
    private var activeAggregateDeviceID: AudioObjectID = AudioObjectID(kAudioObjectUnknown)
    private var activeIOProcID: AudioDeviceIOProcID?

    private let supportedBrowsers: [(bundleID: String, appName: String, isSafari: Bool)] = [
        ("com.google.Chrome", "Google Chrome", false),
        ("com.apple.Safari", "Safari", true),
        ("company.thebrowser.Browser", "Arc", false),
        ("com.brave.Browser", "Brave Browser", false),
        ("com.microsoft.edgemac", "Microsoft Edge", false)
    ]

    private init() {}

    /// 播报开始前调用：暂停/静音系统其他正在发声的软件（腾讯视频、YouTube、Spotify、Music 等）
    func beginInterruption(enabled: Bool) {
        guard enabled else { return }
        lock.lock()
        activeSpeakCount += 1
        let isFirst = (activeSpeakCount == 1)
        lock.unlock()

        guard isFirst else { return }

        // 1) 优先尝试真正暂停原生音乐客户端（Spotify / Apple Music）
        let pausedSpotify = pauseAppIfPlaying(bundleID: "com.spotify.client", appName: "Spotify")
        let pausedMusic = pauseAppIfPlaying(bundleID: "com.apple.Music", appName: "Music")

        // 2) 尝试通过浏览器脚本暂停正在播放的 YouTube / HTML5 音视频标签页
        var didPauseBrowserList: [String] = []
        for b in supportedBrowsers where isAppRunning(b.bundleID) {
            if pauseBrowserVideoIfPlaying(appName: b.appName, isSafari: b.isSafari) {
                didPauseBrowserList.append(b.appName)
            }
        }

        // 5) 核心底层保底机制：创建 CoreAudio 全局进程静音 Tap 并启动 Aggregate Device IO 读取循环
        // 在 CoreAudio 中，只有当 Tap 被 Aggregate Device 的 IOProc 处于 active read 状态时，系统才会切断被 Tap 捕获的其他全部进程（含子进程）发往扬声器的声音！
        startGlobalCoreAudioMuteTapExcludingSelf()

        if pausedSpotify || pausedMusic || !didPauseBrowserList.isEmpty || activeMuteTapID != AudioObjectID(kAudioObjectUnknown) {
            Thread.sleep(forTimeInterval: 0.1)
        }

        lock.lock()
        pausedSpotifyViaAppleScript = pausedSpotify
        pausedMusicViaAppleScript = pausedMusic
        pausedBrowsers = didPauseBrowserList
        lock.unlock()
    }

    /// 播报结束后调用：停止并销毁静音 Tap、恢复此前由本应用暂停的外部媒体
    func endInterruption() {
        lock.lock()
        if activeSpeakCount > 0 { activeSpeakCount -= 1 }
        let shouldResume = (activeSpeakCount == 0)
        let resumeSpotify = shouldResume ? pausedSpotifyViaAppleScript : false
        let resumeMusic = shouldResume ? pausedMusicViaAppleScript : false
        let resumeBrowserList = shouldResume ? pausedBrowsers : []
        if shouldResume {
            pausedSpotifyViaAppleScript = false
            pausedMusicViaAppleScript = false
            pausedBrowsers = []
        }
        lock.unlock()

        guard shouldResume else { return }

        // 1) 先解除 CoreAudio 全局静音 Tap 与 Aggregate Device，恢复音频硬件输出通道
        stopGlobalCoreAudioMuteTap()

        // 3) 恢复此前被暂停的播放器或浏览器视频
        if resumeSpotify {
            resumeApp(appName: "Spotify")
        }
        if resumeMusic {
            resumeApp(appName: "Music")
        }
        for appName in resumeBrowserList {
            let isSafari = (appName == "Safari")
            resumeBrowserVideo(appName: appName, isSafari: isSafari)
        }
    }

    /// 创建排除 NotiVoice 自身的全局 CoreAudio Process Tap，并挂载到私有 Aggregate Device 上启动 IO 读取循环，使 `CATapMuted` 真正生效
    private func startGlobalCoreAudioMuteTapExcludingSelf() {
        guard #available(macOS 14.2, *) else { return }

        var selfObjIDs: [AudioObjectID] = []
        var myPID: pid_t = ProcessInfo.processInfo.processIdentifier
        var selfProcObj = AudioObjectID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var translateAddr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        if AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &translateAddr,
            UInt32(MemoryLayout<pid_t>.size),
            &myPID,
            &size,
            &selfProcObj
        ) == noErr, selfProcObj != AudioObjectID(kAudioObjectUnknown) {
            selfObjIDs.append(selfProcObj)
        }

        let desc = CATapDescription(stereoGlobalTapButExcludeProcesses: selfObjIDs)
        let tapUUID = UUID()
        desc.uuid = tapUUID
        desc.name = "NotiVoiceExclusiveFocusTap"
        desc.isPrivate = true
        desc.muteBehavior = CATapMuteBehavior(rawValue: 1) ?? .unmuted // 1 = CATapMuted
        if #available(macOS 26.0, *) {
            if let myBundleID = Bundle.main.bundleIdentifier {
                desc.bundleIDs = [myBundleID]
                desc.isExclusive = true
            }
        }

        var tapID = AudioObjectID(kAudioObjectUnknown)
        guard AudioHardwareCreateProcessTap(desc, &tapID) == noErr,
              tapID != AudioObjectID(kAudioObjectUnknown) else {
            return
        }
        activeMuteTapID = tapID

        // CoreAudio 要求 Tap 必须挂载到一个运行中的 Aggregate Device 上并启动 IOProc 读取，才会触发对被捕获进程的静音抑制
        let aggUID = "cn.lemoai.notivoice.mutetap.\(UUID().uuidString)"
        let aggDesc: [String: Any] = [
            kAudioAggregateDeviceNameKey: "NotiVoiceMuteAggregate",
            kAudioAggregateDeviceUIDKey: aggUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [
                [
                    kAudioSubTapUIDKey: tapUUID.uuidString,
                    kAudioSubTapDriftCompensationKey: true
                ]
            ]
        ]

        var aggDeviceID = AudioObjectID(kAudioObjectUnknown)
        if AudioHardwareCreateAggregateDevice(aggDesc as CFDictionary, &aggDeviceID) == noErr,
           aggDeviceID != AudioObjectID(kAudioObjectUnknown) {
            activeAggregateDeviceID = aggDeviceID
            var ioProcID: AudioDeviceIOProcID?
            let status = AudioDeviceCreateIOProcIDWithBlock(&ioProcID, aggDeviceID, callbackQueue) { _, _, _, _, _ in
                // 仅激活 Tap 读取流以使 CoreAudio 执行静音抑制，丢弃捕获到的静音缓冲数据
            }
            if status == noErr, let ioProcID = ioProcID {
                activeIOProcID = ioProcID
                _ = AudioDeviceStart(aggDeviceID, ioProcID)
            }
        }
    }

    private func stopGlobalCoreAudioMuteTap() {
        guard #available(macOS 14.2, *) else { return }
        if activeAggregateDeviceID != AudioObjectID(kAudioObjectUnknown) {
            if let ioProcID = activeIOProcID {
                _ = AudioDeviceStop(activeAggregateDeviceID, ioProcID)
                _ = AudioDeviceDestroyIOProcID(activeAggregateDeviceID, ioProcID)
                activeIOProcID = nil
            }
            _ = AudioHardwareDestroyAggregateDevice(activeAggregateDeviceID)
            activeAggregateDeviceID = AudioObjectID(kAudioObjectUnknown)
        }
        if activeMuteTapID != AudioObjectID(kAudioObjectUnknown) {
            _ = AudioHardwareDestroyProcessTap(activeMuteTapID)
            activeMuteTapID = AudioObjectID(kAudioObjectUnknown)
        }
    }

    /// 暂停浏览器中正在播放的 YouTube / 网页音视频
    private func pauseBrowserVideoIfPlaying(appName: String, isSafari: Bool) -> Bool {
        let js = "(function(){var m=document.querySelectorAll('video,audio');var p=false;for(var i=0;i<m.length;i++){if(!m[i].paused&&!m[i].ended){m[i].dataset.notivoicePaused='1';m[i].pause();p=true;}}var y=document.querySelector('#movie_player');if(!p&&y&&typeof y.getPlayerState==='function'&&y.getPlayerState()===1){y.pauseVideo();document.body.dataset.notivoiceYtPaused='1';p=true;}return p?'PAUSED':'NO';})()"
        let tabScript: String
        if isSafari {
            tabScript = """
            tell application "Safari"
                repeat with w in windows
                    repeat with t in tabs of w
                        try
                            set r to do JavaScript "\(js)" in t
                            if r is "PAUSED" then return "PAUSED"
                        end try
                    end repeat
                end repeat
            end tell
            return "NO"
            """
        } else {
            tabScript = """
            tell application "\(appName)"
                repeat with w in windows
                    repeat with t in tabs of w
                        try
                            set r to execute t javascript "\(js)"
                            if r is "PAUSED" then return "PAUSED"
                        end try
                    end repeat
                end repeat
            end tell
            return "NO"
            """
        }
        if let script = NSAppleScript(source: tabScript) {
            var err: NSDictionary?
            let out = script.executeAndReturnError(&err)
            if out.stringValue == "PAUSED" {
                return true
            }
        }
        return false
    }

    private func resumeBrowserVideo(appName: String, isSafari: Bool) {
        let js = "(function(){var m=document.querySelectorAll('video,audio');for(var i=0;i<m.length;i++){if(m[i].dataset.notivoicePaused==='1'){delete m[i].dataset.notivoicePaused;m[i].play();}}if(document.body&&document.body.dataset.notivoiceYtPaused==='1'){delete document.body.dataset.notivoiceYtPaused;var y=document.querySelector('#movie_player');if(y&&typeof y.playVideo==='function'){y.playVideo();}}})()"
        let tabScript: String
        if isSafari {
            tabScript = """
            tell application "Safari"
                repeat with w in windows
                    repeat with t in tabs of w
                        try
                            do JavaScript "\(js)" in t
                        end try
                    end repeat
                end repeat
            end tell
            """
        } else {
            tabScript = """
            tell application "\(appName)"
                repeat with w in windows
                    repeat with t in tabs of w
                        try
                            execute t javascript "\(js)"
                        end try
                    end repeat
                end repeat
            end tell
            """
        }
        if let script = NSAppleScript(source: tabScript) {
            var err: NSDictionary?
            _ = script.executeAndReturnError(&err)
        }
    }

    private func isAppRunning(_ bundleID: String) -> Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty
    }

    private func pauseAppIfPlaying(bundleID: String, appName: String) -> Bool {
        guard isAppRunning(bundleID) else { return false }
        let src = """
        tell application "\(appName)"
            if player state is playing then
                pause
                return "PAUSED"
            end if
        end tell
        return "NO"
        """
        guard let script = NSAppleScript(source: src) else { return false }
        var err: NSDictionary?
        let out = script.executeAndReturnError(&err)
        return out.stringValue == "PAUSED"
    }

    private func resumeApp(appName: String) {
        let src = """
        tell application "\(appName)"
            if player state is paused then
                play
            end if
        end tell
        """
        guard let script = NSAppleScript(source: src) else { return }
        var err: NSDictionary?
        _ = script.executeAndReturnError(&err)
    }
}

@MainActor final class AudioCoordinator: NSObject {
    static let shared = AudioCoordinator()

    private var inFlight = false
    private var automaticGate: (() -> Bool)?
    // Only an automatic turn is subject to the notification mute gate.
    func stopAutomaticIfMuted() {
        guard let gate=automaticGate,!gate() else{return}
        if let p=filePlayer,let c=fileCont {
            fileCont=nil;filePlayer=nil;p.stop()
            finishPlayback(cont:c,result:false)
        } else if speechCont != nil {
            synthesizer.stopSpeaking()
        }
    }
    private var waiting: [CheckedContinuation<Void,Never>] = []
    private var speed: Float = 1
    private(set) var engine = "系统语音"
    private var fileSpeed: Float = 1
    private var filePlayer: AVAudioPlayer?
    private let synthesizer = NSSpeechSynthesizer()

    private var fileCont: CheckedContinuation<Bool, Never>?
    private var speechCont: CheckedContinuation<Bool, Never>?

    // 配置（由 VoiceStore 注入，speak 时快照，避免跨线程访问隔离状态）
    private var volume: Float = 0.8
    private var pauseOtherAudio: Bool = true
    private var fishKey = ""
    private var model = FishModelPolicy.defaultModel
    private var dictionaryID = ""
    private var dictionaryVersionID = ""
    private var resolveVoiceID: ((Int) -> String)?
    private var cacheDirPath: String = ""
    private var trimLimit: Int = 100

    private override init() {
        super.init()
        synthesizer.delegate = self
    }

    func configure(volume: Float, speed: Float = 1, pauseOtherAudio: Bool = true, fishKey: String, model: String,
                   dictionaryID: String = "", dictionaryVersionID: String = "",
                   resolveVoiceID: @escaping (Int) -> String,
                   cacheDirPath: String, trimLimit: Int = 100) {
        self.volume = volume
        self.speed = min(1.75,max(0.6,speed))
        self.pauseOtherAudio = pauseOtherAudio
        self.fishKey = fishKey
        self.model = model
        self.resolveVoiceID = resolveVoiceID
        self.dictionaryID = dictionaryID
        self.dictionaryVersionID = dictionaryVersionID
        self.cacheDirPath = cacheDirPath
        self.trimLimit = trimLimit
    }

    /// Explicit model-only preference change. No Keychain, other configuration,
    /// request, cache or playback mutation. A currently prepared plan is immutable.
    @discardableResult func applyFreeModel(_ exact: String) -> Bool {
        guard FishModelPolicy.selectedFree(exact) == exact else { return false }
        model = exact
        return true
    }

    /// 统一串行播放入口：返回 true 表示已播放完成（含系统 TTS 兜底），false 表示彻底失败。
    func speak(text: String, slot: Int, sample: VoiceSample? = nil, diagnostic: ((FishSpeechDiagnostic) -> Void)? = nil, allowed: (() -> Bool)? = nil) async -> Bool {
        // Hold the turn until the delegate reports completion, including cache misses.
        if inFlight { await withCheckedContinuation { waiting.append($0) } }
        inFlight = true
        automaticGate=allowed
        var muteTimer:Timer?
        if allowed != nil {
            muteTimer=Timer.scheduledTimer(withTimeInterval:1,repeats:true){[weak self] _ in Task { @MainActor in self?.stopAutomaticIfMuted() }}
        }
        defer {
            muteTimer?.invalidate()
            automaticGate=nil
            if waiting.isEmpty { inFlight = false }
            else { waiting.removeFirst().resume() }
        }
        guard !Task.isCancelled,allowed?() != false else { return false }
        let level = sample?.volume ?? volume, pause = pauseOtherAudio
        let key = (sample?.key ?? fishKey).trimmingCharacters(in:.whitespacesAndNewlines)
        fileSpeed = sample?.speed ?? speed
        var invalidConfiguration: String? = nil
        var fishDiagnostic: FishSpeechDiagnostic?
        defer { if let fishDiagnostic { diagnostic?(fishDiagnostic) } }
        if !key.isEmpty && cacheDirPath.isEmpty { fishDiagnostic = FishSpeechDiagnostic(kind:.cacheDirectory) }
        if !key.isEmpty && !cacheDirPath.isEmpty {
            do {
                if let plan = try fishPlan(text:text,slot:slot,sample:sample) {
                    // Explicit dictionary preview uses fresh synthesis, never a cached
                    // success mistaken for evidence about a newly copied version.
                    let previewOnly = sample != nil && plan.dictionary != nil
                    let filename = previewOnly ? "preview-\(UUID().uuidString).mp3" : plan.cacheFilename
                    let url = URL(fileURLWithPath:cacheDirPath).appendingPathComponent(filename)
                    defer { if previewOnly {try? FileManager.default.removeItem(at:url)} }
                    let cached = !previewOnly && FileManager.default.fileExists(atPath:url.path)
                    if !cached {
                        guard allowed?() != false else{return false}
                        let result = await plan.fetch(using:DeviceTransport.session)
                        fishDiagnostic = result.diagnostic
                        guard allowed?() != false else{return false}
                        if let data = result.data {
                            do {
                                try data.write(to:url,options:.atomic)
                                if !previewOnly {trimCacheDir(cacheDirPath,limit:trimLimit)}
                            } catch { fishDiagnostic?.kind = .cacheWrite }
                        }
                    }
                    if FileManager.default.fileExists(atPath:url.path) {
                        guard allowed?() != false else{return false}
                        let played = await withCheckedContinuation { playFile(url,volume:level,pauseOther:pause,cont:$0) }
                        if played { engine = (cached ? "Fish 缓存" : "Fish Audio") + " · " + plan.effectiveModel; return true }
                        guard allowed?() != false else{return false}
                        if fishDiagnostic == nil { fishDiagnostic = FishSpeechDiagnostic(kind:.playback) }
                        else { fishDiagnostic?.kind = .playback }
                        try? FileManager.default.removeItem(at:url)
                    }
                }
            } catch {
                // Invalid IDs/model must never produce an unpinned request or
                // silently bill a provider default model; retain existing system TTS fallback.
                invalidConfiguration = (error as? FishSpeechConfigurationError)?.errorDescription ?? "Fish 设置无效"
            }
        }
        if slot>3 {engine="指定音色不可用 · 未回退";return false}
        engine = key.isEmpty ? "系统语音" : (invalidConfiguration.map {
            $0 + "已切换系统语音"
        } ?? ("Fish 不可用，已切换系统语音" + (fishDiagnostic.map { " · " + $0.safeLine } ?? "")))
        guard allowed?() != false else{return false}
        return await withCheckedContinuation { speakSystem(text,volume:level,pauseOther:pause,cont:$0) }
    }

    /// Same preflight for queued notices, manual replay and unsaved preview fields.
    /// Internal for tests; constructing a plan performs no network I/O.
    func fishPlan(text: String, slot: Int, sample: VoiceSample? = nil) throws -> FishSpeechPlan? {
        let key = (sample?.key ?? fishKey).trimmingCharacters(in:.whitespacesAndNewlines)
        guard !key.isEmpty else { return nil }
        let reference=sample?.voice(slot) ?? resolveVoiceID?(slot) ?? ""
        if slot>3 && reference.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {throw FishSpeechConfigurationError.voice}
        return try FishSpeechPlan.make(text:text,rawModel:sample?.model ?? model,
            voice:reference,key:key,
            dictionaryID:sample.map { $0.dictionaryID } ?? dictionaryID,
            versionID:sample.map { $0.dictionaryVersionID } ?? dictionaryVersionID)
    }

    private func finishPlayback(cont: CheckedContinuation<Bool, Never>?, result: Bool) {
        SystemMediaInterrupter.shared.endInterruption()
        cont?.resume(returning: result)
    }

    private func trimCacheDir(_ dir: String, limit: Int) {
        let fm = FileManager.default
        let url = URL(fileURLWithPath: dir)
        guard let files = try? fm.contentsOfDirectory(at: url, includingPropertiesForKeys: [.contentModificationDateKey], options: .skipsHiddenFiles).filter({ $0.pathExtension == "mp3" }),
              files.count > limit else { return }
        let dated = files.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date.distantPast) }
        for (f, _) in dated.sorted(by: { $0.1 < $1.1 }).prefix(files.count - limit) { try? fm.removeItem(at: f) }
    }

    private func playFile(_ url: URL, volume: Float, pauseOther: Bool, cont: CheckedContinuation<Bool, Never>) {
        guard let p = try? AVAudioPlayer(contentsOf: url) else {
            cont.resume(returning: false)
            return
        }
        filePlayer = p; p.enableRate = true; p.rate = fileSpeed; p.volume = volume; p.delegate = self
        // 先 prepareToPlay 让 CoreAudio 注册本进程的 AudioProcess 对象，随后创建排除本进程的全局静音 Tap
        p.prepareToPlay()
        SystemMediaInterrupter.shared.beginInterruption(enabled: pauseOther)
        fileCont = cont
        guard p.play() else {
            fileCont = nil; filePlayer = nil
            finishPlayback(cont: cont, result: false)
            return
        }
    }

    private func speakSystem(_ text: String, volume: Float, pauseOther: Bool, cont: CheckedContinuation<Bool, Never>) {
        synthesizer.rate = 175 * fileSpeed
        synthesizer.volume = volume
        SystemMediaInterrupter.shared.beginInterruption(enabled: pauseOther)
        speechCont = cont
        if !synthesizer.startSpeaking(text) {
            speechCont = nil
            finishPlayback(cont: cont, result: false)
        }
    }
}

extension AudioCoordinator: @preconcurrency AVAudioPlayerDelegate {
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        guard filePlayer === player else { return }
        let c = fileCont; fileCont = nil; filePlayer = nil
        finishPlayback(cont:c,result:flag)
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        audioPlayerDidFinishPlaying(player,successfully:false)
    }
}

extension AudioCoordinator: NSSpeechSynthesizerDelegate {
    func speechSynthesizer(_ sender: NSSpeechSynthesizer, didFinishSpeaking finished: Bool) {
        guard let c = speechCont else{return}; speechCont = nil
        finishPlayback(cont:c,result:finished)
    }
}
