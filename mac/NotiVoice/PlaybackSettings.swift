import SwiftUI
import Intents

struct PlaybackPolicy {
    static func validTime(_ value: String) -> Bool {
        value.range(of:"^([01][0-9]|2[0-3]):[0-5][0-9]$",options:.regularExpression) != nil
    }
    static func quiet(muted:Bool,follow:Bool) -> Bool {
        if muted { return true }
        guard follow else { return false }
        let center = INFocusStatusCenter.default
        return center.authorizationStatus == .authorized && center.focusStatus.isFocused == true
    }
}

struct FocusPreference: View {
    @ObservedObject var store:VoiceStore
    @State private var denied = false
    var body: some View {
        VStack(alignment:.leading,spacing:6) {
            Toggle("跟随系统专注模式",isOn:Binding(get:{store.followFocus},set:{ enabled in
                guard enabled else { store.followFocus = false; return }
                INFocusStatusCenter.default.requestAuthorization { result in
                    DispatchQueue.main.async {
                        store.followFocus = result == .authorized
                        denied = !store.followFocus
                    }
                }
            }))
            Text(denied ? "系统未授权访问专注状态，请在系统设置中允许，或使用手动静音。" : "系统共享专注状态时，专注期间收到的通知只记录，不补播。")
                .font(.caption).foregroundStyle(.secondary)
        }
    }
}

struct SyncOverview: View {
    @ObservedObject var store:VoiceStore
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            Text(store.statusLine).bold()
            Text(store.status).foregroundStyle(.secondary)
            if let sync = store.lastSync { Text("上次同步 " + sync.formatted()) }
            HStack {
                ReliChip(label:"待播",value:store.queuedCount,color:.blue)
                ReliChip(label:"需处理",value:store.attentionCount,color:.orange)
                ReliChip(label:"待回执",value:store.ackPending,color:.blue)
                ReliChip(label:"隔离",value:store.ackQuarantined,color:.red)
            }
            HStack {
                Button("立即同步"){ Task { await store.poll() } }
                Button("重试回执"){ Task { await store.flushAcks() } }
                if store.attentionCount > 0 { Button("重试播放"){ store.retryAttentionAll() } }
            }
            Text("语音与缓存仅保存在本机。开启 Fish Audio 后，播报文字将发送给 Fish Audio。")
                .font(.caption).foregroundStyle(.secondary)
        }
    }
}

struct VoiceSample {
    let key:String
    let model:String
    let voices:[String]
    let speed:Float
    let volume:Float
    var dictionaryID:String = ""
    var dictionaryVersionID:String = ""
    var extraVoices:[Int:String] = [:]
    func voice(_ slot:Int) -> String {
        VoiceCatalog.reference(slot,legacy:voices,extra:extraVoices)
    }
}

struct VoicePreview:View {
    @ObservedObject var store:VoiceStore
    @State private var text="您有一条新的提醒。"
    @State private var slot=1
    @State private var confirm=false
    var body: some View {
        VStack(alignment:.leading,spacing:8) {
            Text("试听当前设置").bold()
            TextField("输入试听文字",text:$text).textFieldStyle(.roundedBorder)
            HStack {
                Picker("音色",selection:$slot) {
                    ForEach(store.voiceSlots){v in Text("#\(v.slot) · "+v.name).tag(v.slot)}
                }.frame(maxWidth:280)
                Button("试听") {
                    if store.fishKey.isEmpty { store.testVoice(text:text,slot:slot) }
                    else {confirm=true}
                }.disabled(store.speaking || store.testingSynthesis || text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || text.count>200)
                .confirmationDialog("试听使用当前输入的模型、音色和词典；可能调用 Fish Audio 并产生费用。",isPresented:$confirm) {
                    Button("继续试听"){ store.testVoice(text:text,slot:slot) }
                    Button("取消",role:.cancel){}
                }
            }
        }
    }
}

struct PronunciationPreference: View {
    @ObservedObject var store: VoiceStore
    var body: some View {
        VStack(alignment:.leading,spacing:6) {
            Text("Fish Audio 发音词典（可选）").font(.subheadline).bold()
            HStack(spacing:8) {
                Text("词典 ID").frame(width:105,alignment:.leading)
                TextField("复制 Dictionary ID",text:$store.dictionaryID).textFieldStyle(.roundedBorder)
            }
            HStack(spacing:8) {
                Text("已发布版本 ID").frame(width:105,alignment:.leading)
                TextField("复制 Latest Version ID",text:$store.dictionaryVersionID).textFieldStyle(.roundedBorder)
            }
            Text("Fish Audio 网页 → 发音词典 → 发布新版本 → 更多操作，复制 Dictionary ID 和 Latest Version ID。两项都填或都留空。更新词典后请填入新版本 ID 并保存。")
                .font(.caption).foregroundStyle(.secondary)
            Text("建议使用 Alias（替换文本）规则；保存后先试听实际词语。旧免费模型仍原样携带词典引用；中文 Alias 为通用替换规则，但 HTTP 200 不保证词典已应用或模型实际读法，需用代表词语试听。词典 ID 或版本无法解析时 Fish 可能跳过它。")
                .font(.caption).foregroundStyle(.secondary)
            Button("清空词典（保存后生效）") {
                store.dictionaryID = ""
                store.dictionaryVersionID = ""
            }.font(.caption)
        }
    }
}
