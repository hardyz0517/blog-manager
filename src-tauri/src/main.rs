#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod article_formulas;
mod article_images;
mod clone;
mod commands;
mod commit_message;
mod config;
mod content;
mod deployment;
mod environment;
mod git;
mod preview;
mod process;
mod watch;

fn main() {
    commands::run();
}

#[cfg(test)]
mod tests;
