use crate::{
    config::{Profile, Proxy, Repository},
    environment::{gh, github_slug},
    git::{self, Repo},
    process::{redact, AppError, Result},
};
use chrono::{DateTime, Utc};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use url::Url;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    sha: String,
    state: &'static str,
    url: String,
    message: Option<String>,
    detail: Option<String>,
    created_at: Option<DateTime<Utc>>,
    started_at: Option<DateTime<Utc>>,
    completed_at: Option<DateTime<Utc>>,
    pushed_at: Option<DateTime<Utc>>,
    conclusion: Option<String>,
}

#[derive(Deserialize)]
struct Branch {
    commit: BranchCommit,
}

#[derive(Deserialize)]
struct BranchCommit {
    sha: String,
    commit: CommitMessage,
}

#[derive(Deserialize)]
struct CommitMessage {
    message: String,
}

#[derive(Deserialize)]
struct WorkflowRuns {
    workflow_runs: Vec<Run>,
}

#[derive(Deserialize)]
struct Run {
    id: u64,
    run_attempt: u64,
    head_sha: String,
    head_branch: String,
    head_commit: Option<CommitMessage>,
    status: String,
    conclusion: Option<String>,
    created_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
struct WorkflowJobs {
    jobs: Vec<Job>,
}

#[derive(Deserialize)]
struct Job {
    id: u64,
    name: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<DateTime<Utc>>,
    completed_at: Option<DateTime<Utc>>,
}

fn api_url(slug: &str, segments: &[&str]) -> Url {
    let mut url = Url::parse("https://api.github.com").unwrap();
    url.path_segments_mut()
        .unwrap()
        .extend(["repos"])
        .extend(slug.split('/'))
        .extend(segments);
    url
}

fn request<T: DeserializeOwned>(
    repo: &Repo<'_>,
    proxy: &Proxy,
    endpoint: &Url,
    extra: &[&str],
) -> Result<T> {
    let mut args = vec!["api", "--hostname", "github.com"];
    args.extend_from_slice(extra);
    args.push(endpoint.as_str());
    let result = gh(repo.tools, repo.root, proxy, &args)?;
    Ok(serde_json::from_slice(&result.stdout)?)
}

pub fn query(
    repo: &Repo<'_>,
    proxy: &Proxy,
    remote: &str,
    profile: &Profile,
    stored: &Repository,
    sha: Option<&str>,
) -> Result<Deployment> {
    let slug =
        github_slug(remote).ok_or_else(|| AppError::input("当前发布远端不是 GitHub 仓库"))?;
    let head = if sha.is_none() {
        let endpoint = api_url(&slug, &["branches", &profile.branch]);
        Some(request::<Branch>(repo, proxy, &endpoint, &[])?.commit)
    } else {
        None
    };
    let sha = sha
        .or_else(|| head.as_ref().map(|head| head.sha.as_str()))
        .ok_or_else(|| AppError::input("无法确定远端提交"))?;
    git::check_hash(sha)?;
    let message = head.as_ref().map(|head| head.commit.message.clone());
    let pushed_at = stored
        .published_at
        .filter(|_| stored.published.as_deref() == Some(sha));

    let mut endpoint = api_url(&slug, &["actions", "workflows", &profile.workflow, "runs"]);
    endpoint.query_pairs_mut().extend_pairs([
        ("branch", profile.branch.as_str()),
        ("head_sha", sha),
        ("per_page", "1"),
    ]);
    let runs = request::<WorkflowRuns>(repo, proxy, &endpoint, &[])?;
    let run = matching_run(&runs.workflow_runs, sha, &profile.branch);

    let mut workflow_url = Url::parse(&format!("https://github.com/{slug}/actions/workflows/"))
        .map_err(|_| AppError::input("无效的 GitHub 工作流地址"))?;
    workflow_url
        .path_segments_mut()
        .unwrap()
        .pop_if_empty()
        .push(&profile.workflow);
    let mut deployment = Deployment {
        sha: sha.into(),
        state: "waiting",
        url: workflow_url.to_string(),
        message,
        detail: None,
        created_at: None,
        started_at: None,
        completed_at: None,
        pushed_at,
        conclusion: None,
    };
    let Some(run) = run else {
        return Ok(deployment);
    };

    deployment.url = format!("https://github.com/{slug}/actions/runs/{}", run.id);
    deployment.state = state(run);
    deployment.created_at = run.created_at;
    deployment.conclusion = run.conclusion.clone();
    if let Some(commit) = &run.head_commit {
        deployment.message = Some(commit.message.clone());
    }
    if run.status == "completed" || deployment.state == "running" {
        let mut endpoint = api_url(
            &slug,
            &[
                "actions",
                "runs",
                &run.id.to_string(),
                "attempts",
                &run.run_attempt.to_string(),
                "jobs",
            ],
        );
        endpoint.query_pairs_mut().append_pair("per_page", "100");
        if let Ok(pages) =
            request::<Vec<WorkflowJobs>>(repo, proxy, &endpoint, &["--paginate", "--slurp"])
        {
            let jobs: Vec<_> = pages.into_iter().flat_map(|page| page.jobs).collect();
            (deployment.started_at, deployment.completed_at) =
                job_times(&jobs, run.status == "completed");
            if deployment.state == "failed" {
                let failures: Vec<_> = jobs
                    .iter()
                    .filter(|job| job.conclusion.as_deref() == Some("failure"))
                    .collect();
                if let Some(job) = failures.first() {
                    deployment.url.push_str(&format!("/job/{}", job.id));
                    deployment.detail = Some(format!(
                        "失败任务：{}",
                        failures
                            .iter()
                            .map(|job| redact(&job.name))
                            .collect::<Vec<_>>()
                            .join("、")
                    ));
                }
            }
        }
    }
    Ok(deployment)
}

fn matching_run<'a>(runs: &'a [Run], sha: &str, branch: &str) -> Option<&'a Run> {
    runs.iter()
        .find(|run| run.head_sha == sha && run.head_branch == branch)
}

fn state(run: &Run) -> &'static str {
    match (run.status.as_str(), run.conclusion.as_deref()) {
        ("completed", Some("success")) => "success",
        (
            "completed",
            Some(
                "failure" | "cancelled" | "timed_out" | "startup_failure" | "action_required"
                | "stale",
            ),
        ) => "failed",
        ("in_progress", _) => "running",
        ("requested" | "queued" | "waiting" | "pending", _) => "waiting",
        _ => "unknown",
    }
}

fn job_times(jobs: &[Job], finished: bool) -> (Option<DateTime<Utc>>, Option<DateTime<Utc>>) {
    let started = jobs
        .iter()
        .filter(|job| job.conclusion.as_deref() != Some("skipped"))
        .filter_map(|job| job.started_at)
        .min();
    // A skipped job may have no timestamps. A started job must have a recorded
    // end before this attempt can supply a complete interval.
    let completed = if finished
        && jobs.iter().all(|job| {
            job.status == "completed" && (job.started_at.is_none() || job.completed_at.is_some())
        }) {
        jobs.iter().filter_map(|job| job.completed_at).max()
    } else {
        None
    };
    (started, completed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_uses_runs_for_the_requested_commit_and_branch() {
        let runs: Vec<Run> = serde_json::from_value(json!([
            { "id": 1, "run_attempt": 1, "head_sha": "old", "head_branch": "main", "status": "completed", "conclusion": "success" },
            { "id": 2, "run_attempt": 1, "head_sha": "new", "head_branch": "other", "status": "completed", "conclusion": "success" },
            { "id": 3, "run_attempt": 2, "head_sha": "new", "head_branch": "main", "status": "queued" }
        ])).unwrap();
        let relevant = matching_run(&runs, "new", "main").unwrap();
        assert_eq!(relevant.run_attempt, 2);
        assert_eq!(state(relevant), "waiting");
        assert!(matching_run(&runs[..2], "new", "main").is_none());
    }

    #[test]
    fn measures_the_current_attempt_from_actual_job_times() {
        let jobs: Vec<Job> = serde_json::from_value(json!([
            { "id": 1, "name": "build", "status": "completed", "started_at": "2026-12-10T01:20:00Z", "completed_at": "2026-12-10T01:20:30Z" },
            { "id": 2, "name": "deploy", "status": "completed", "started_at": "2026-12-10T01:20:32Z", "completed_at": "2026-12-10T01:20:48Z" },
            { "id": 3, "name": "skipped", "status": "completed" }
        ])).unwrap();
        let (start, end) = job_times(&jobs, true);
        assert_eq!((end.unwrap() - start.unwrap()).num_seconds(), 48);
        assert_eq!(job_times(&jobs, false), (start, None));
        assert_eq!(job_times(&[], true), (None, None));
    }
}
