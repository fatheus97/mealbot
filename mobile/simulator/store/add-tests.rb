# Adds StoreTests to the Xcode project, with the app as the host. Run by ios.yml on
# GitHub's Mac only, so the project in the repository keeps its one target.
require "xcodeproj"

project = Xcodeproj::Project.open("ios/App/App.xcodeproj")
app = project.targets.find { |t| t.name == "App" }
tests = project.new_target(:unit_test_bundle, "StoreTests", :ios, "16.0")
tests.add_dependency(app)
group = project.new_group("StoreTests", File.expand_path(__dir__))
tests.add_file_references([group.new_reference("StoreTests.swift")])
tests.add_resources([group.new_reference("Store.storekit")])
tests.build_configurations.each do |c|
  c.build_settings.merge!(
    "BUNDLE_LOADER" => "$(TEST_HOST)",
    "GENERATE_INFOPLIST_FILE" => "YES",
    "PRODUCT_BUNDLE_IDENTIFIER" => "com.trymealbot.app.StoreTests",
    "PRODUCT_NAME" => "$(TARGET_NAME)",
    "SWIFT_VERSION" => "5.0",
    "TEST_HOST" => "$(BUILT_PRODUCTS_DIR)/App.app/App",
  )
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_test_target(tests)
scheme.save_as(project.path, "StoreTests", true)
