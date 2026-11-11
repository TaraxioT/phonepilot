import ReplayKit

/// Broadcast Upload Extension entry point. Frame serving arrives in task I2.
final class SampleHandler: RPBroadcastSampleHandler {
    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {}
}
