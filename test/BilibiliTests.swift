// Run only in the pinned Coda iOS test target. The workflow appends the two
// files straight from the release ZIP. No cookies, credentials or test login.
import AVFoundation
import Foundation
import Testing
import UIKit
@testable import CodaCore

// Exercise Coda's real probe, MP4 opening request and seek path. No test code
// supplies request headers or downloads the audio on the player's behalf.
private final class StreamReader: AudioStreamSourceDelegate {
    private let chunks = AsyncThrowingStream<Data, Error>.makeStream()

    func read(_ source: RemoteAudioSource, at offset: Int) async throws -> Data {
        source.delegate = self
        defer { source.close(); source.delegate = nil }
        source.seek(at: offset)
        var bytes = Data()
        for try await chunk in chunks.stream { bytes.append(chunk) }
        try Task.checkCancellation()
        return bytes
    }

    func dataAvailable(source: CoreAudioStreamSource, data: Data) { chunks.continuation.yield(data) }
    func endOfFileOccurred(source: CoreAudioStreamSource) { chunks.continuation.finish() }
    func errorOccurred(source: CoreAudioStreamSource, error: Error) { chunks.continuation.finish(throwing: error) }
    func metadataReceived(data: [String: String]) {}
}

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
            let provider = try #require(MusicProvider(rawValue: "bilibili"))
            let card = try #require(PluginModels.playlist(item, provider: provider))
            let detail = try await app.call("catalog@1", "getPlaylistDetail", PluginModels.json(card))
            let count = try #require(detail["songs"]?.array?.count)
            #expect(count > 0)
            #expect(card.trackCount == count)
            #expect(detail["playlist"]?["trackCount"]?.int == count)
            let image = try #require(item["coverUrl"]?.string?.resizedImageURL(384))
            let (data, _) = try await URLSession.shared.data(from: image)
            #expect(UIImage(data: data) != nil)
        }
    }

    #if CODA_BILI_COMPAT
    @Test func mediaRequests() throws {
        let url = try #require(URL(string: "https://cdn.bilivideo.com/audio.m4s"))
        var request = URLRequest(url: url)
        request.applyMediaOrigin()
        #expect(request.value(forHTTPHeaderField: "Referer") == "https://www.bilibili.com/")
        #expect(request.value(forHTTPHeaderField: "Cookie") == nil)
        #expect(request.value(forHTTPHeaderField: "Range") == "bytes=0-")
        request.setValue("bytes=128-511", forHTTPHeaderField: "Range")
        request.applyMediaOrigin()
        #expect(request.value(forHTTPHeaderField: "Range") == "bytes=128-511")
        var other = URLRequest(url: try #require(URL(string: "https://cdn.bilivideo.com.example.org/audio.m4s")))
        other.applyMediaOrigin()
        #expect(other.value(forHTTPHeaderField: "Referer") == nil)
        #expect(other.value(forHTTPHeaderField: "Range") == nil)
    }
    #endif

    @Test(.timeLimit(.minutes(2))) func fragmentedAAC() async throws {
        try await withHost { app in
            let result = try await app.call("search@1", "searchSongs", "BV1914y1r7uk?p=9", 1, 0)
            let song = try #require(result["items"]?.array?.first)
            let media = try await app.call("playback.audio@1", "getAudioSource", song, "exhigh")
            guard let url = ScriptAudioSource.stream(media), url.scheme == "data" else {
                Issue.record("Expected an inline AAC stream")
                return
            }
            let engine = AudioPlaybackEngine()
            defer { engine.clear() }
            engine.volume = 0
            let started = await engine.load(url, autoplay: true, startTimeout: 20)
            try #require(started)
            for target in [0.0, 152.0, 36.0] {
                if target > 0 { engine.seek(to: target) }
                let goal = target == 0 ? 11.0 : target + 2
                for _ in 0..<220 {
                    if let error = engine.error { throw error }
                    if let t = engine.currentPlaybackTime, (goal...(goal + 4)).contains(t), engine.state == .playing { break }
                    try await Task.sleep(nanoseconds: 100_000_000)
                }
                let position = try #require(engine.currentPlaybackTime)
                try #require(engine.state == .playing)
                try #require((goal...(goal + 4)).contains(position))
            }
        }
    }

    @Test(.timeLimit(.minutes(2))) func playingAndSeeking() async throws {
        try await withHost { app in
            let result = try await app.call("search@1", "searchSongs", "BV1WKg3z5Ehi", 1, 0)
            let song = try #require(result["items"]?.array?.first)
            let stream = try await app.call("playback.audio@1", "getAudioSource", song, "hires")
            let url = try #require(ScriptAudioSource.stream(stream))
            let platform = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "platform" }?.value
            #expect(platform == "iphone")
            let engine = AudioPlaybackEngine()
            defer { engine.clear() }
            engine.volume = 0
            let started = await engine.load(url, autoplay: true, startTimeout: 30)
            if let error = engine.error { throw error }
            try #require(started)
            for target in [0.0, 152.0] {
                if target > 0 { engine.seek(to: target) }
                for _ in 0..<150 {
                    if let error = engine.error { throw error }
                    if let seconds = engine.currentPlaybackTime, seconds >= target + 0.5 { break }
                    try await Task.sleep(nanoseconds: 100_000_000)
                }
                let position = try #require(engine.currentPlaybackTime)
                try #require(engine.state == .playing)
                try #require(((target + 0.5)...(target + 6)).contains(position))
            }
        }
    }

    @Test(.timeLimit(.minutes(2))) func recordingAndGuestAudio() async throws {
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
            let source = RemoteAudioSource(networking: NetworkingClient(), url: url,
                underlyingQueue: DispatchQueue(label: "coda.test.bilibili"))
            let audio = try await StreamReader().read(source, at: 0)
            try #require(audio.count == stream["size"]?.int)
            let middle = audio.count / 2
            let suffix = try await StreamReader().read(source, at: middle)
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
