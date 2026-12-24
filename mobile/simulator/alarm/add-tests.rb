# Adds AlarmTests to the Xcode project. Run by ios.yml on GitHub's Mac only, so the
# project in the repository keeps its one target.
require "xcodeproj"

project = Xcodeproj::Project.open("ios/App/App.xcodeproj")
app = project.targets.find { |t| t.name == "App" }
tests = project.new_target(:ui_test_bundle, "AlarmTests", :ios, "26.0")
tests.add_dependency(app)
group = project.new_group("AlarmTests", File.expand_path(__dir__))
tests.add_file_references([group.new_reference("AlarmTests.swift")])
tests.build_configurations.each do |c|
  c.build_settings.merge!(
    "GENERATE_INFOPLIST_FILE" => "YES",
    "PRODUCT_BUNDLE_IDENTIFIER" => "com.trymealbot.app.AlarmTests",
    "PRODUCT_NAME" => "$(TARGET_NAME)",
    "SWIFT_VERSION" => "5.0",
    "TEST_TARGET_NAME" => "App",
  )
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_test_target(tests)
scheme.save_as(project.path, "AlarmTests", true)
