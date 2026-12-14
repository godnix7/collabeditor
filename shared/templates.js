// Starter projects offered when a room is created.
export const TEMPLATES = {
  javascript: { label: 'JavaScript', files: [
    { path: 'main.js', content: "const { greet } = require('./lib/greet')\n\nconsole.log(greet('world'))\n" },
    { path: 'lib/greet.js', content: "exports.greet = name => `Hello, ${name}!`\n" },
  ] },
  python: { label: 'Python', files: [
    { path: 'main.py', content: 'from helpers import mean\n\nmarks = [72, 85, 91, 64]\nprint("Average:", mean(marks))\n' },
    { path: 'helpers.py', content: 'def mean(values):\n    return sum(values) / len(values)\n' },
  ] },
  cpp: { label: 'C++', files: [
    { path: 'main.cpp', content: '#include <iostream>\n#include <vector>\n\nint main() {\n  std::vector<int> marks = {72, 85, 91, 64};\n  int total = 0;\n  for (int m : marks) total += m;\n  std::cout << "Average: " << total / marks.size() << std::endl;\n  return 0;\n}\n' },
  ] },
  java: { label: 'Java', files: [
    { path: 'Main.java', content: 'public class Main {\n  public static void main(String[] args) {\n    int[] marks = {72, 85, 91, 64};\n    System.out.println("Average: " + Stats.mean(marks));\n  }\n}\n' },
    { path: 'Stats.java', content: 'class Stats {\n  static double mean(int[] values) {\n    int total = 0;\n    for (int v : values) total += v;\n    return (double) total / values.length;\n  }\n}\n' },
  ] },
  web: { label: 'Web page (HTML, CSS, JavaScript)', files: [
    { path: 'index.html', content: '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>My page</title>\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <h1>Counter</h1>\n  <button id="add">Clicked 0 times</button>\n  <script src="script.js"></script>\n</body>\n</html>\n' },
    { path: 'style.css', content: 'body { font: 16px system-ui, sans-serif; margin: 32px; }\nbutton { font: inherit; padding: 8px 16px; }\n' },
    { path: 'script.js', content: "let count = 0\nconst button = document.getElementById('add')\nbutton.addEventListener('click', () => {\n  count++\n  button.textContent = `Clicked ${count} times`\n})\n" },
  ] },
}
