// Run only in the pinned Coda iOS test target. The workflow appends the two
// files straight from the release ZIP. No cookies, credentials or test login.
import AVFoundation
import Foundation
import Testing
import UIKit
@testable import CodaCore

@Suite(.serialized)
@MainActor struct BilibiliTests {
    private func withHost(_ check: (ScriptPlatform) async throws -> Void) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let data = try #require(Data(base64Encoded: pluginBase64))
        let manifest = try JSONDecoder().decode(PluginManifest.self, from: data)
        try manifest.validate(hostVersion: "0.1.7")
        try data.write(to: root.appendingPathComponent("plugin.json"))
        let script = try #require(Data(base64Encoded: indexBase64))
        try script.write(to: root.appendingPathComponent("index.js"))
        let runtime = PluginRuntime(manifest: manifest, directory: root, dataDirectory: root, legacyKeys: [])
        try await runtime.start()
        defer { runtime.stop() }
        let source = try #require(manifest.sources.first)
        let registration = try #require(runtime.sourceRegistrations["bilibili"])
        try await check(ScriptPlatform(runtime: runtime, source: source, registration: registration))
    }

    @Test func activation() async throws {
        try await withHost { app in
            for method in ["createQr", "sendSmsCode", "smsLogin", "webLogin"] {
                #expect(app.has("auth@1", method))
            }
            let response = try await app.call("search@1", "searchSongs", "", 1, 0)
            #expect(response["items"]?.array?.isEmpty == true)
        }
    }

    @Test func publicCover() async throws {
        try await withHost { app in
            let result = try await app.call("search@1", "searchPlaylists", "fid:44233921", 1, 0)
            let item = try #require(result["items"]?.array?.first)
            let image = try #require(item["coverUrl"]?.string?.resizedImageURL(384))
            let (data, _) = try await URLSession.shared.data(from: image)
            #expect(UIImage(data: data) != nil)
        }
    }

    @Test func recordingAndGuestAudio() async throws {
        try await withHost { app in
            let result = try await app.call("search@1", "searchSongs", "BV1q4FTeBEMj?p=2", 1, 0)
            let item = try #require(result["items"]?.array?.first)
            let provider = try #require(MusicProvider(rawValue: "bilibili"))
            let song = try #require(PluginModels.song(item, provider: provider))
            #expect(song.name == "晴天")
            #expect(song.artists == "周杰伦")
            let target = RecordingTarget(title: song.name, artists: [song.artists], album: "", duration: song.duration)
            #expect(RecordingMatcher.score(title: "晴天", artists: ["周杰伦"], album: nil,
                duration: 269, target: target, policy: .lyrics) != nil)
            #expect(RecordingMatcher.titleMatch("晴天 (Remix)", target: target) == nil)
            _ = try await app.lyric(for: song)
            let stream = try await app.call("playback.audio@1", "getAudioSource", PluginModels.json(song), "exhigh")
            let url = try #require(ScriptAudioSource.stream(stream))
            var request = URLRequest(url: url)
            #if CODA_BILI_COMPAT
            request.applyMediaOrigin()
            #expect(request.value(forHTTPHeaderField: "Referer") == "https://www.bilibili.com/")
            #expect(request.value(forHTTPHeaderField: "Cookie") == nil)
            #endif
            request.setValue("bytes=0-", forHTTPHeaderField: "Range")
            let (audio, response) = try await URLSession.shared.data(for: request)
            try #require((response as? HTTPURLResponse)?.statusCode == 206)
            try #require(audio.count == stream["size"]?.int)
            let middle = audio.count / 2
            request.setValue("bytes=\(middle)-", forHTTPHeaderField: "Range")
            let (suffix, seekResponse) = try await URLSession.shared.data(for: request)
            try #require((seekResponse as? HTTPURLResponse)?.statusCode == 206)
            #expect(suffix.elementsEqual(audio.dropFirst(middle)))
            let local = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
            try audio.write(to: local)
            defer { try? FileManager.default.removeItem(at: local) }
            let asset = AVURLAsset(url: local)
            let tracks = try await asset.loadTracks(withMediaType: .audio)
            let track = try #require(tracks.first)
            let reader = try AVAssetReader(asset: asset)
            reader.timeRange = CMTimeRange(start: CMTime(seconds: 152, preferredTimescale: 600),
                                           duration: CMTime(seconds: 2, preferredTimescale: 600))
            let output = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
            reader.add(output)
            try #require(reader.startReading())
            var samples = 0
            while let buffer = output.copyNextSampleBuffer() { samples += CMSampleBufferGetNumSamples(buffer) }
            #expect(samples > 32000)
        }
    }
}
