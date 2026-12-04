import Foundation
@testable import InfinitumKit
import XCTest

final class CloudFilesTests: XCTestCase {
    private let date = Date(timeIntervalSince1970: 1_700_000_000)

    private var sample: [CloudItem] {
        [
            CloudItem(id: "1", name: "report.pdf", kind: .document, sizeBytes: 2048, modified: date),
            CloudItem(id: "2", name: "Photos", kind: .folder, modified: date),
            CloudItem(id: "3", name: "beach.JPG", kind: .image, sizeBytes: 1_048_576, modified: date),
            CloudItem(id: "4", name: "Archive", kind: .folder, modified: date),
            CloudItem(id: "5", name: "data.bin", kind: .other, sizeBytes: 512, modified: date),
        ]
    }

    func testKindFromExtension() {
        XCTAssertEqual(CloudFiles.kind(forName: "scan.PDF"), .document)
        XCTAssertEqual(CloudFiles.kind(forName: "holiday.heic"), .image)
        XCTAssertEqual(CloudFiles.kind(forName: "backup.zip"), .other)
        XCTAssertEqual(CloudFiles.kind(forName: "README"), .other)
    }

    func testFolderFlagWinsOverExtension() {
        XCTAssertEqual(CloudFiles.kind(forName: "photos.pdf", isFolder: true), .folder)
    }

    func testFoldersComeFirstThenNames() {
        let names = CloudFiles.ordered(sample).map(\.name)
        XCTAssertEqual(names, ["Archive", "Photos", "beach.JPG", "data.bin", "report.pdf"])
    }

    func testFilterByKind() {
        let folders = CloudFiles.visible(sample, kind: .folder)
        XCTAssertEqual(folders.map(\.name), ["Archive", "Photos"])
    }

    func testSearchIgnoresCaseAndDiacritics() {
        XCTAssertEqual(CloudFiles.visible(sample, matching: "PHOTO").map(\.name), ["Photos"])
        let cafe = [CloudItem(id: "c", name: "Café menu.txt", kind: .document, sizeBytes: 10, modified: date)]
        XCTAssertEqual(CloudFiles.visible(cafe, matching: "cafe").count, 1)
    }

    func testWhitespaceQueryMatchesEverything() {
        XCTAssertEqual(CloudFiles.visible(sample, matching: "   ").count, sample.count)
    }

    func testFoldersHaveNoSize() {
        let folder = CloudItem(id: "f", name: "Docs", kind: .folder, sizeBytes: 999, modified: date)
        XCTAssertNil(folder.sizeBytes)
        XCTAssertEqual(CloudFiles.totalBytes(of: [folder]), 0)
    }

    func testTotalCountsOnlyFiles() {
        XCTAssertEqual(CloudFiles.totalBytes(of: sample), 2048 + 1_048_576 + 512)
    }

    func testFormattedSizeUnits() {
        XCTAssertEqual(CloudFiles.formattedSize(0), "0 B")
        XCTAssertEqual(CloudFiles.formattedSize(512), "512 B")
        XCTAssertEqual(CloudFiles.formattedSize(1536), "1.5 KB")
        XCTAssertEqual(CloudFiles.formattedSize(1_048_576), "1.0 MB")
        XCTAssertEqual(CloudFiles.formattedSize(3_221_225_472), "3.0 GB")
        XCTAssertEqual(CloudFiles.formattedSize(-5), "0 B")
    }

    func testSummaryLine() {
        XCTAssertEqual(CloudFiles.summary(of: sample), "2 folders · 3 files · 1.0 MB")
        XCTAssertEqual(CloudFiles.summary(of: []), "0 folders · 0 files · 0 B")
    }

    func testSummarySingularWords() {
        let one = [CloudItem(id: "x", name: "Notes", kind: .folder, modified: date)]
        XCTAssertEqual(CloudFiles.summary(of: one), "1 folder · 0 files · 0 B")
    }
}
