import Foundation

// Actual running bundle metadata, injected by the packaging script. Version and
// capability are different concepts; protocol support is negotiated independently.
struct BuildVersion {
    let version:String
    let build:String
    let stamp:String
    static let current=BuildVersion(info:Bundle.main.infoDictionary ?? [:])
    init(info:[String:Any]){
        let raw=info["NVVersion"] as? String ?? ""
        version=raw.range(of:#"^\d+\.\d+\.\d+(?:-rc\.\d+)?$"#,options:.regularExpression) == nil ? "未核验" : raw
        build=info["CFBundleVersion"] as? String ?? "?"
        let commit=info["NVGitCommit"] as? String ?? "dev"
        let time=info["NVBuildTime"] as? String ?? "-"
        let variant=info["NVBuildVariant"] as? String ?? "-"
        let dirty=(info["NVGitDirty"] as? String=="yes") ? " · 含未提交改动" : ""
        stamp="V\(version) · build \(build) · 标识 \(commit) · \(variant) · \(time)\(dirty)"
    }
    var menuLabel:String { version=="未核验" ? "版本未核验" : "V"+version }
}
